import { supabase } from '@/integrations/supabase/client';

/** Headers for the team's own /api functions: the server checks who is signed in. */
export async function teamHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${session?.access_token || ''}`,
  };
}
