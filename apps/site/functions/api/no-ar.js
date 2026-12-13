// Música no ar enviada direto pelo Elite Radio (o estúdio que está no ar), sem passar pelo RDS.
// Grava uma linha na tabela now_playing do Supabase, a mesma que o site (script.js) e o app leem; a capa
// é buscada aqui (cache, iTunes, Deezer) e gravada junto; sem capa, o site e o app ainda tentam /api/capa.
//
//   POST /api/no-ar   Authorization: Bearer <NO_AR_API_KEY>
//   { "artist": "GRUPO TRADIÇÃO", "music": "BARQUINHO", "studio": "TAQUA" }
//   artist e music vazios (vinheta, comercial): grava "" e o site mostra o padrão (Pop FM 107,9).
//
// Variáveis secretas no painel do Cloudflare Pages: NO_AR_API_KEY (a mesma chave configurada no Elite Radio)
// e SUPABASE_SERVICE_ROLE_KEY (já usada por /api/conta e /api/promo-admin).

import { capaDaMusica } from './capa.js';

const SUPABASE_URL = 'https://uvesuhizitwlkbizjxlc.supabase.co';
const ESPERA_CAPA_MS = 4000;
const MAX = 200;

const json = (dados, status = 200) =>
  new Response(JSON.stringify(dados), { status, headers: { 'Content-Type': 'application/json' } });

// Comparação em tempo constante (não vaza o tamanho do acerto pelo tempo de resposta).
function iguais(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let dif = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) dif |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return dif === 0;
}

const limpar = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX) : '');

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return json({ error: 'Método não permitido' }, 405);

  const esperada = env.NO_AR_API_KEY;
  const servico = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!esperada || !servico) return json({ error: 'Servidor sem NO_AR_API_KEY ou SUPABASE_SERVICE_ROLE_KEY' }, 500);

  const recebida = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!recebida || !iguais(recebida, esperada)) return json({ error: 'Não autorizado' }, 401);

  let corpo;
  try {
    corpo = await request.json();
  } catch {
    return json({ error: 'JSON inválido' }, 400);
  }
  const artist = limpar(corpo?.artist);
  const music = limpar(corpo?.music);

  // Capa junto com a música (como o monitor antigo fazia); demorando, grava sem e o site busca depois.
  let cover = null;
  if (artist && music) {
    const espera = new Promise((ok) => setTimeout(() => ok({ cover: null }), ESPERA_CAPA_MS));
    cover = (await Promise.race([capaDaMusica(env, artist, music).catch(() => ({ cover: null })), espera])).cover;
  }

  // SUPABASE_URL só no teste local (wrangler pages dev --binding), para não gravar na base real
  const resposta = await fetch(`${env.SUPABASE_URL || SUPABASE_URL}/rest/v1/now_playing`, {
    method: 'POST',
    headers: {
      apikey: servico,
      Authorization: `Bearer ${servico}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    // title igual ao do monitor antigo; a capa fica com /api/capa, como já faz o site e o app
    // artist e music são NOT NULL na tabela; vazio o site e o app tratam como o padrão
    body: JSON.stringify({ title: 'Tocando Agora', artist, music, cover }),
  });
  if (!resposta.ok) {
    const detalhe = (await resposta.text()).slice(0, 300);
    return json({ error: `Supabase respondeu ${resposta.status}`, detalhe }, 502);
  }
  return json({ ok: true });
}
