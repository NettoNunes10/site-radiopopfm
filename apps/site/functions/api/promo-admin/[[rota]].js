// API do painel /admin/promocoes: promoções, inscritos, sorteio, telas de abertura do app e envio de imagens.
// Protegida pela mesma senha mestra do /admin (NEWSMAKER_PASSWORD). Fala com o Supabase usando a
// chave de serviço (SUPABASE_SERVICE_ROLE_KEY, secreta, no painel do Cloudflare Pages), que passa por cima do RLS.
//
// Rotas:
//   GET    /api/promo-admin/promocoes             lista, com o total de inscritos
//   POST   /api/promo-admin/promocoes             cria ou atualiza (com id)
//   DELETE /api/promo-admin/promocoes/:id
//   GET    /api/promo-admin/inscritos/:promo      lista completa (?formato=csv para baixar)
//   GET    /api/promo-admin/sorteios/:promo
//   POST   /api/promo-admin/sortear/:promo        sorteia um inscrito ainda não sorteado
//   PATCH  /api/promo-admin/sorteios/:id          { situacao, observacao }
//   GET    /api/promo-admin/avisos
//   POST   /api/promo-admin/avisos                cria ou atualiza (com id)
//   DELETE /api/promo-admin/avisos/:id
//   POST   /api/promo-admin/upload                multipart, campo "arquivo"; devolve { url }

const SUPABASE_URL = 'https://uvesuhizitwlkbizjxlc.supabase.co';
const BUCKET = 'midia-app';
const PAGINA = 1000; // limite padrão de linhas por resposta do PostgREST no Supabase

const json = (dados, status = 200) =>
  new Response(JSON.stringify(dados), { status, headers: { 'Content-Type': 'application/json' } });

function cliente(env) {
  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  return async function sb(caminho, init = {}) {
    const r = await fetch(`${SUPABASE_URL}${caminho}`, {
      ...init,
      headers: {
        apikey: chave,
        Authorization: `Bearer ${chave}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const texto = await r.text();
    let corpo = null;
    try {
      corpo = texto ? JSON.parse(texto) : null;
    } catch {
      corpo = texto;
    }
    if (!r.ok) {
      const msg = (corpo && (corpo.message || corpo.error || corpo.msg)) || `Supabase respondeu HTTP ${r.status}`;
      throw Object.assign(new Error(msg), { status: r.status });
    }
    return corpo;
  };
}

// Só os campos que o painel pode gravar; o resto (id, datas de criação) o banco cuida.
const CAMPOS_PROMO = [
  'titulo', 'resumo', 'premio', 'descricao', 'regulamento', 'imagem_url', 'exclusiva_app',
  'idade_minima', 'inicio', 'fim', 'sorteio_em', 'publicada', 'resultado',
];
const CAMPOS_AVISO = [
  'titulo', 'imagem_url', 'botao_rotulo', 'botao_acao', 'promocao_id', 'link_url',
  'frequencia', 'inicio', 'fim', 'ativo', 'prioridade',
];

function filtrar(obj, campos) {
  const saida = {};
  for (const c of campos) {
    if (c in obj) saida[c] = obj[c] === '' ? null : obj[c];
  }
  return saida;
}

async function salvar(sb, tabela, dados, id) {
  const pref = { Prefer: 'return=representation' };
  const linhas = id
    ? await sb(`/rest/v1/${tabela}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: pref, body: JSON.stringify(dados) })
    : await sb(`/rest/v1/${tabela}`, { method: 'POST', headers: pref, body: JSON.stringify(dados) });
  return linhas[0];
}

async function todosInscritos(sb, promo) {
  const linhas = [];
  for (let desde = 0; ; desde += PAGINA) {
    const parte = await sb(
      `/rest/v1/inscritos_painel?promocao_id=eq.${encodeURIComponent(promo)}&order=id.asc&limit=${PAGINA}&offset=${desde}`,
    );
    linhas.push(...parte);
    if (parte.length < PAGINA) return linhas;
  }
}

function csv(linhas) {
  const colunas = ['id', 'criado_em', 'nome', 'whatsapp', 'cidade', 'declarou_idade', 'origem', 'plataforma'];
  const cel = (v) => {
    const s = v == null ? '' : String(v);
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Ponto e vírgula e BOM: o Excel em português abre direto, com acentos certos.
  return '﻿' + [colunas.join(';'), ...linhas.map((l) => colunas.map((c) => cel(l[c])).join(';'))].join('\r\n');
}

async function enviarImagem(env, request) {
  const form = await request.formData();
  const arquivo = form.get('arquivo');
  if (!arquivo || typeof arquivo === 'string') return json({ error: 'Envie o arquivo no campo "arquivo".' }, 400);
  const tipos = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const ext = tipos[arquivo.type];
  if (!ext) return json({ error: 'Use JPG, PNG ou WEBP.' }, 400);
  if (arquivo.size > 5 * 1024 * 1024) return json({ error: 'A imagem passa de 5 MB.' }, 400);

  const caminho = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
    method: 'POST',
    headers: {
      apikey: chave,
      Authorization: `Bearer ${chave}`,
      'Content-Type': arquivo.type,
      'Cache-Control': 'max-age=31536000',
    },
    body: arquivo.stream(),
  });
  if (!r.ok) return json({ error: `Storage respondeu HTTP ${r.status}: ${await r.text()}` }, 502);
  return json({ url: `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${caminho}` });
}

export async function onRequest({ request, env, params }) {
  if (!env.NEWSMAKER_PASSWORD || request.headers.get('Authorization') !== `Bearer ${env.NEWSMAKER_PASSWORD}`) {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'Falta configurar SUPABASE_SERVICE_ROLE_KEY no Cloudflare Pages.' }, 500);
  }

  const sb = cliente(env);
  const [recurso, id] = params.rota || [];
  const metodo = request.method;
  const url = new URL(request.url);

  try {
    if (recurso === 'promocoes') {
      if (metodo === 'GET') {
        return json(await sb('/rest/v1/promocoes?select=*,inscricoes(count)&order=criado_em.desc'));
      }
      if (metodo === 'POST') {
        const corpo = await request.json();
        return json(await salvar(sb, 'promocoes', filtrar(corpo, CAMPOS_PROMO), corpo.id));
      }
      if (metodo === 'DELETE' && id) {
        await sb(`/rest/v1/promocoes?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
        return json({ ok: true });
      }
    }

    if (recurso === 'inscritos' && metodo === 'GET' && id) {
      const linhas = await todosInscritos(sb, id);
      if (url.searchParams.get('formato') === 'csv') {
        return new Response(csv(linhas), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="inscritos-${id.slice(0, 8)}.csv"`,
          },
        });
      }
      return json(linhas);
    }

    if (recurso === 'sorteios') {
      if (metodo === 'GET' && id) {
        return json(await sb(`/rest/v1/sorteios?promocao_id=eq.${encodeURIComponent(id)}&order=sorteado_em.asc`));
      }
      if (metodo === 'PATCH' && id) {
        const corpo = await request.json();
        const dados = filtrar(corpo, ['situacao', 'observacao']);
        const linhas = await sb(`/rest/v1/sorteios?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(dados),
        });
        return json(linhas[0]);
      }
    }

    if (recurso === 'sortear' && metodo === 'POST' && id) {
      return json(await sb('/rest/v1/rpc/sortear', { method: 'POST', body: JSON.stringify({ p_promocao: id }) }));
    }

    if (recurso === 'avisos') {
      if (metodo === 'GET') {
        return json(await sb('/rest/v1/avisos_abertura?select=*&order=ativo.desc,prioridade.desc,criado_em.desc'));
      }
      if (metodo === 'POST') {
        const corpo = await request.json();
        return json(await salvar(sb, 'avisos_abertura', filtrar(corpo, CAMPOS_AVISO), corpo.id));
      }
      if (metodo === 'DELETE' && id) {
        await sb(`/rest/v1/avisos_abertura?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
        return json({ ok: true });
      }
    }

    if (recurso === 'upload' && metodo === 'POST') return await enviarImagem(env, request);

    return json({ error: 'Rota não encontrada' }, 404);
  } catch (e) {
    return json({ error: e.message || 'Erro inesperado' }, e.status && e.status < 500 ? e.status : 502);
  }
}
