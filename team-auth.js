/**
 * Who may use the team's own /api functions.
 *
 * The site's login says who holds the token. The team list and the admin role in the same
 * database say what that person may open: the same permission the page itself asks for in
 * src/components/ProtectedRoute.tsx. Sign-up is open to clients, so being signed in is not
 * enough. When the login does not answer, nobody gets in.
 */
const TIMEOUT_MS = 8000;

async function ask(path, token) {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const response = await fetch(`${base}${path}`, {
    headers: {
      apikey: process.env.SUPABASE_ANON_KEY || '',
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: response.status, body: response.ok ? await response.json() : null };
}

function answered(reply) {
  if (reply.status !== 200) throw new Error(`login answered ${reply.status}`);
  return reply.body;
}

/** 200 for a team member with this permission or an admin, else the refusal and its reason. */
async function decide(token, permission) {
  const login = await ask('/auth/v1/user', token);
  if (login.status === 401 || login.status === 403) return [401, 'sign-in not accepted'];
  const userId = answered(login)?.id;
  if (typeof userId !== 'string' || !userId) return [401, 'sign-in names nobody'];

  const members = answered(await ask(
    `/rest/v1/team_portal_members?select=permissions&user_id=eq.${encodeURIComponent(userId)}`, token));
  if (Array.isArray(members) && members.some((member) => member.permissions?.includes(permission))) return [200, ''];

  // The database's own definition of an admin.
  if (answered(await ask('/rest/v1/rpc/is_admin', token)) === true) return [200, ''];
  return [403, `no ${permission} permission`];
}

export function requireTeam(permission) {
  return async (req, res, next) => {
    let status;
    let reason;
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
    if (!token) {
      [status, reason] = [401, 'no sign-in sent'];
    } else {
      try {
        [status, reason] = await decide(token, permission);
      } catch (error) {
        [status, reason] = [503, `login unavailable (${error.name}: ${error.message})`];
      }
    }
    if (status === 200) return next();
    // Never the token and never the person.
    console.warn(`team sign-in refused: ${req.method} ${req.route?.path} ${status} ${reason}`);
    const message = { 401: 'Unauthorized', 403: 'Forbidden', 503: 'Sign-in could not be checked' }[status];
    return res.status(status).json({ error: message });
  };
}
