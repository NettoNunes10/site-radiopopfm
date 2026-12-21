// Apaga a conta do ouvinte (app e página /promocoes). Exigência da Apple e do Google para apps com cadastro.
// Recebe o token de sessão do próprio ouvinte; só a conta dona do token é apagada.
// Perfil e inscrições somem junto (on delete cascade). Nos sorteios fica só a cópia do nome do ganhador.
// Precisa da variável secreta SUPABASE_SERVICE_ROLE_KEY no painel do Cloudflare Pages.

const SUPABASE_URL = 'https://uvesuhizitwlkbizjxlc.supabase.co';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

const json = (dados, status = 200) =>
  new Response(JSON.stringify(dados), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method !== 'DELETE') return json({ error: 'Método não permitido' }, 405);

  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!chave) return json({ error: 'Servidor sem SUPABASE_SERVICE_ROLE_KEY' }, 500);

  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Sem sessão' }, 401);

  // Confere o token no próprio Supabase e descobre de quem ele é.
  const quem = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: chave, Authorization: `Bearer ${token}` },
  });
  if (!quem.ok) return json({ error: 'Sessão inválida' }, 401);
  const { id } = await quem.json();
  if (!id) return json({ error: 'Sessão inválida' }, 401);

  const apagar = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${id}`, {
    method: 'DELETE',
    headers: { apikey: chave, Authorization: `Bearer ${chave}` },
  });
  if (!apagar.ok) return json({ error: `Supabase respondeu HTTP ${apagar.status}` }, 502);

  return json({ ok: true });
}
