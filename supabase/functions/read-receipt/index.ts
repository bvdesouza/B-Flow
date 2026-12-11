// Edge Function: lê um comprovante de pagamento (foto ou PDF) com a IA do Google (Gemini)
// e devolve valor, data e nome de quem pagou. A chave GEMINI_API_KEY fica só no servidor.
//
// Segredos (Supabase > Edge Functions > Secrets):
//   GEMINI_API_KEY  -> chave criada em https://aistudio.google.com/apikey
//   GEMINI_MODEL    -> opcional (padrão: gemini-flash-lite-latest)

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const PROMPT = `Você recebe um comprovante de pagamento brasileiro (Pix, TED, transferência, boleto).
Extraia os dados e responda SOMENTE com JSON:
- is_receipt: true se a imagem for mesmo um comprovante de pagamento
- amount: valor pago em reais, número com ponto decimal (ex.: 150.00)
- date: data do pagamento no formato AAAA-MM-DD
- time: horário HH:MM, se aparecer
- payer_name: nome completo de quem PAGOU (origem / pagador)
- payer_document: CPF/CNPJ do pagador como aparece (pode estar mascarado)
- receiver_name: nome de quem RECEBEU (destino / recebedor)
- bank: banco ou app do pagador
- transaction_id: identificador / código da transação (ID, E2E ou autenticação)
- description: mensagem ou descrição escrita no Pix, se houver
Use null quando um campo não aparecer. Não invente dados.`;

const schema = {
  type: 'OBJECT',
  properties: {
    is_receipt: { type: 'BOOLEAN' },
    amount: { type: 'NUMBER', nullable: true },
    date: { type: 'STRING', nullable: true },
    time: { type: 'STRING', nullable: true },
    payer_name: { type: 'STRING', nullable: true },
    payer_document: { type: 'STRING', nullable: true },
    receiver_name: { type: 'STRING', nullable: true },
    bank: { type: 'STRING', nullable: true },
    transaction_id: { type: 'STRING', nullable: true },
    description: { type: 'STRING', nullable: true },
  },
  required: ['is_receipt'],
};

const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405);

  // Só usuários logados no B-Flow
  const authHeader = req.headers.get('Authorization') || '';
  const apikey = req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY') || '';
  const userRes = await fetch(Deno.env.get('SUPABASE_URL') + '/auth/v1/user', {
    headers: { Authorization: authHeader, apikey },
  });
  if (!authHeader || !userRes.ok) return json({ error: 'Faça login para continuar.' }, 401);

  const apiKey = Deno.env.get('GEMINI_API_KEY');
  if (!apiKey) return json({ error: 'A leitura automática ainda não foi configurada (falta a GEMINI_API_KEY).' }, 500);

  let body: { file?: string; mimeType?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Envio inválido.' }, 400);
  }
  const mimeType = (body.mimeType || '').toLowerCase();
  const file = (body.file || '').replace(/^data:[^,]+,/, '');
  if (!file || !ALLOWED.includes(mimeType)) return json({ error: 'Envie uma foto ou PDF do comprovante.' }, 400);
  if (file.length > 9_000_000) return json({ error: 'Arquivo muito grande. Envie um de até 6 MB.' }, 413);

  // Modelos "lite" respondem em poucos segundos. O raciocínio ("thinking") fica no mínimo,
  // porque ler um comprovante é uma tarefa simples. Os modelos Gemini 3.x usam thinkingLevel;
  // os 2.5 usam thinkingBudget. Cada modelo tenta as variações até uma ser aceita.
  const models = [
    Deno.env.get('GEMINI_MODEL'),
    'gemini-flash-lite-latest',
    'gemini-3.1-flash-lite',
    'gemini-flash-latest',
    'gemini-2.5-flash',
  ].filter((m, i, arr): m is string => !!m && arr.indexOf(m) === i);

  type Thinking = 'level' | 'none' | 'budget';
  const THINKING_VARIANTS: Thinking[] = ['level', 'none', 'budget'];

  const callGemini = async (model: string, thinking: Thinking) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const generationConfig: Record<string, unknown> = {
        temperature: 0,
        responseMimeType: 'application/json',
        responseSchema: schema,
      };
      if (thinking === 'level') generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };
      if (thinking === 'budget') generationConfig.thinkingConfig = { thinkingBudget: 0 };
      return await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mimeType, data: file } }, { text: PROMPT }] }],
          generationConfig,
        }),
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let lastError = '';
  for (const model of models) {
    const started = Date.now();
    let res: Response | null = null;
    try {
      for (const thinking of THINKING_VARIANTS) {
        res = await callGemini(model, thinking);
        if (res.status !== 400) break;
        const detail = await res.text();
        console.error('Gemini 400', model, thinking, detail.slice(0, 300));
        lastError = '400 em ' + model;
      }
    } catch (err) {
      console.error('Gemini timeout/erro de rede', model, String(err));
      lastError = 'tempo esgotado em ' + model;
      continue;
    }
    if (!res || res.status === 400) continue;

    if (res.status === 404) {
      lastError = 'modelo indisponível: ' + model;
      continue;
    }
    if (!res.ok) {
      const detail = await res.text();
      console.error('Gemini error', model, res.status, detail.slice(0, 500));
      lastError = res.status + ' em ' + model;
      continue;
    }

    const data = await res.json();
    console.log('read-receipt', model, (Date.now() - started) + 'ms');
    const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
    try {
      const parsed = JSON.parse(text);
      return json({ result: parsed, model, ms: Date.now() - started });
    } catch {
      return json({ error: 'Não consegui entender o comprovante. Confira se a imagem está nítida.' }, 422);
    }
  }

  console.error('No Gemini model available', lastError);
  return json({ error: 'A IA não está disponível agora.' }, 502);
});
