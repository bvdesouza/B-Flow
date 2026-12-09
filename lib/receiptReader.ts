// Leitura automática de comprovantes: a IA lê o comprovante (Edge Function "read-receipt")
// e o app descobre de qual aluno é e quais aulas ele paga.

import { supabase } from './supabase';
import { buildPaymentUpdate } from './payments';
import { uploadReceipt, todayISO } from './receipts';

export type ReceiptData = {
  is_receipt: boolean;
  amount: number | null;
  date: string | null;
  time?: string | null;
  payer_name: string | null;
  payer_document?: string | null;
  receiver_name?: string | null;
  bank?: string | null;
  transaction_id?: string | null;
  description?: string | null;
};

export type PixCharge = {
  id: string;
  student_id: string;
  student_name: string | null;
  is_group: boolean;
  session_ids: string[];
  amount: number;
  txid: string;
  status: string;
  created_at: string;
};

export type PayerOption = { id: string; name: string; isGroup: boolean; payerNames: string[]; planId?: string | null };

export type ReceiptMatch = {
  charge: PixCharge | null;
  option: PayerOption | null;
  confidence: 'alta' | 'media' | 'baixa';
  reason: string;
};

// ---------- Arquivo -> base64 (fotos reduzidas para enviar rápido) ----------
const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const shrinkImage = (file: Blob): Promise<Blob> =>
  new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      // Comprovante é texto: 1200 px já fica nítido e o envio é bem mais rápido
      const MAX = 1200;
      const ratio = Math.min(MAX / img.width, MAX / img.height, 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * ratio);
      canvas.height = Math.round(img.height * ratio);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        resolve(file);
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((b) => {
        URL.revokeObjectURL(url);
        resolve(b || file);
      }, 'image/jpeg', 0.75);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });

export const readReceipt = async (file: File): Promise<ReceiptData> => {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const body = isPdf ? file : await shrinkImage(file);
  const mimeType = isPdf ? 'application/pdf' : (body.type || 'image/jpeg');
  const base64 = await blobToBase64(body);

  const { data, error } = await supabase.functions.invoke('read-receipt', {
    body: { file: base64, mimeType },
  });
  if (error) {
    let message = 'Não foi possível ler o comprovante.';
    try {
      const ctx: any = (error as any).context;
      const parsed = ctx && typeof ctx.json === 'function' ? await ctx.json() : null;
      if (parsed?.error) message = parsed.error;
    } catch {
      /* mantém a mensagem padrão */
    }
    throw new Error(message);
  }
  if (!data?.result) throw new Error(data?.error || 'Não foi possível ler o comprovante.');
  const r = data.result as ReceiptData;
  if (typeof r.amount === 'string') r.amount = parseFloat(String(r.amount).replace(/\./g, '').replace(',', '.'));
  return r;
};

// ---------- Descobrir o aluno ----------
const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
export const normalizeName = (s: string) =>
  (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const tokens = (s: string) => normalizeName(s).split(' ').filter((t) => t.length > 1 && !STOP.has(t));

// 0 a 1: quanto o nome de quem pagou se parece com o aluno (ou com quem já pagou por ele)
export const nameScore = (payer: string | null, option: PayerOption): number => {
  if (!payer) return 0;
  const p = normalizeName(payer);
  if (option.payerNames.some((n) => normalizeName(n) === p)) return 1;
  const pt = tokens(payer);
  // Dupla: compara com cada nome do grupo ("Marcio/Veronica")
  const candidates = option.name.split(/[\/,&+]| e /i).map((n) => n.trim()).filter(Boolean);
  let best = 0;
  for (const cand of candidates) {
    const ct = tokens(cand);
    if (ct.length === 0 || pt.length === 0) continue;
    const common = ct.filter((t) => pt.includes(t)).length;
    let score = common / Math.min(ct.length, pt.length);
    if (ct[0] && pt[0] && ct[0] === pt[0]) score = Math.max(score, ct.length === 1 ? 0.9 : 0.6);
    best = Math.max(best, Math.min(score, 0.95));
  }
  return best;
};

export const loadPayerOptions = async (): Promise<PayerOption[]> => {
  const [{ data: students }, { data: groups }] = await Promise.all([
    supabase.from('students').select('*').order('name'),
    supabase.from('groups').select('id, name, class_category, plan_id').order('name'),
  ]);
  const opts: PayerOption[] = (students || []).map((s: any) => ({
    id: s.id,
    name: s.name,
    isGroup: false,
    payerNames: Array.isArray(s.payer_names) ? s.payer_names : [],
    planId: s.plan_id ?? null,
  }));
  (groups || [])
    .filter((g: any) => g.class_category !== 'academia')
    .forEach((g: any) => opts.push({ id: g.id, name: g.name, isGroup: true, payerNames: [], planId: g.plan_id ?? null }));
  return opts;
};

export const loadPendingCharges = async (): Promise<PixCharge[]> => {
  const { data, error } = await supabase
    .from('pix_charges')
    .select('*')
    .eq('status', 'pendente')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) {
    console.error('Erro ao carregar cobranças Pix:', error);
    return [];
  }
  return (data || []).map((c: any) => ({ ...c, amount: Number(c.amount) }));
};

export const findReceiptMatch = (receipt: ReceiptData, options: PayerOption[], charges: PixCharge[]): ReceiptMatch => {
  const amount = Number(receipt.amount) || 0;
  const byId = (id: string) => options.find((o) => o.id === id) || null;

  // 1) Cobrança Pix do mesmo valor (o caminho mais confiável)
  const sameValue = amount > 0 ? charges.filter((c) => Math.abs(c.amount - amount) < 0.01) : [];
  if (sameValue.length > 0) {
    const ranked = sameValue
      .map((c) => {
        const opt = byId(c.student_id);
        return { c, opt, score: opt ? nameScore(receipt.payer_name, opt) : 0 };
      })
      .sort((a, b) => b.score - a.score || new Date(b.c.created_at).getTime() - new Date(a.c.created_at).getTime());
    const top = ranked[0];
    const unique = sameValue.length === 1;
    return {
      charge: top.c,
      option: top.opt || { id: top.c.student_id, name: top.c.student_name || 'Aluno', isGroup: top.c.is_group, payerNames: [] },
      confidence: unique || top.score >= 0.6 ? 'alta' : 'media',
      reason: unique
        ? 'Mesmo valor de uma cobrança Pix que você gerou.'
        : 'Mesmo valor de uma cobrança Pix; escolhido pelo nome de quem pagou.',
    };
  }

  // 2) Pelo nome de quem pagou
  const rankedNames = options
    .map((o) => ({ o, score: nameScore(receipt.payer_name, o) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (rankedNames.length > 0 && rankedNames[0].score >= 0.5) {
    const top = rankedNames[0];
    return {
      charge: null,
      option: top.o,
      confidence: top.score >= 0.9 ? 'alta' : 'media',
      reason: top.score >= 1 ? 'Essa pessoa já pagou por este aluno antes.' : 'Nome parecido com o de quem pagou.',
    };
  }

  return { charge: null, option: null, confidence: 'baixa', reason: 'Não reconheci o aluno. Escolha abaixo.' };
};

// Guarda o nome de quem pagou para reconhecer automaticamente da próxima vez
export const rememberPayer = async (option: PayerOption, payerName: string | null) => {
  if (!payerName || option.isGroup) return;
  const clean = payerName.trim();
  if (!clean || option.payerNames.some((n) => normalizeName(n) === normalizeName(clean))) return;
  const next = [...option.payerNames, clean].slice(-10);
  const { error } = await supabase.from('students').update({ payer_names: next }).eq('id', option.id);
  if (error) console.error('Erro ao salvar o nome de quem pagou:', error);
};

// Confirma uma cobrança Pix: marca as aulas como pagas, guarda o comprovante e fecha a cobrança
export const confirmChargePayment = async (
  charge: PixCharge,
  option: PayerOption,
  receipt: ReceiptData,
  file: File,
) => {
  const { data: sessions, error } = await supabase.from('sessions').select('*').in('id', charge.session_ids);
  if (error) throw new Error('Não foi possível carregar as aulas desta cobrança.');

  for (const session of sessions || []) {
    const individualShare = !charge.is_group && session.type === 'group';
    const attendee_ids = buildPaymentUpdate(session, true, individualShare ? charge.student_id : null);
    const { error: updateError } = await supabase.from('sessions').update({ attendee_ids }).eq('id', session.id);
    if (updateError) throw new Error('Não foi possível marcar as aulas como pagas.');
  }

  await supabase
    .from('pix_charges')
    .update({ status: 'pago', paid_at: new Date().toISOString() })
    .eq('id', charge.id);

  if (!charge.is_group) {
    await supabase.from('students').update({ status: 'Pago' }).eq('id', charge.student_id);
  }

  await uploadReceipt(file, {
    studentId: charge.is_group ? null : charge.student_id,
    studentName: option.name,
    amount: receipt.amount ?? charge.amount,
    paymentDate: receipt.date && /^\d{4}-\d{2}-\d{2}$/.test(receipt.date) ? receipt.date : todayISO(),
    description: 'Pix' + (receipt.payer_name ? ' de ' + receipt.payer_name : '') + ' • ' + charge.session_ids.length + (charge.session_ids.length === 1 ? ' aula' : ' aulas'),
  });

  await rememberPayer(option, receipt.payer_name);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('agenda-updated'));
};
