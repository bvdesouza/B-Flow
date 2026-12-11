// Leitura automática de comprovantes: a IA lê o comprovante (Edge Function "read-receipt")
// e o app descobre de qual aluno é e quais aulas ele paga.

import { supabase } from './supabase';
import { buildPaymentUpdate } from './payments';
import { uploadReceipt, todayISO } from './receipts';
import { buildFinanceItems, pendingAmount, FinanceData, SessionItem } from './financeItems';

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

export type PayerOption = {
  id: string;
  name: string;
  isGroup: boolean;
  payerNames: string[];
  planId?: string | null;
  memberIds?: string[]; // dupla/grupo: alunos que fazem parte
};

export type ReceiptMatch = {
  charge: PixCharge | null;
  option: PayerOption | null;
  confidence: 'alta' | 'media' | 'baixa';
  reason: string;
  // Aulas pendentes que somam exatamente o valor pago (quando encontradas)
  sessionIds?: string[];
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
  const [{ data: students }, { data: groups }, { data: links }] = await Promise.all([
    supabase.from('students').select('*').order('name'),
    supabase.from('groups').select('id, name, class_category, plan_id').order('name'),
    supabase.from('group_students').select('group_id, student_id'),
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
    .forEach((g: any) =>
      opts.push({
        id: g.id,
        name: g.name,
        isGroup: true,
        payerNames: [],
        planId: g.plan_id ?? null,
        memberIds: (links || []).filter((l: any) => l.group_id === g.id).map((l: any) => l.student_id),
      }),
    );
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

// Dados de aulas/planos para calcular quanto cada aluno ou dupla ainda deve
export const loadFinanceData = async (): Promise<FinanceData> => {
  const [sessions, plans, groups, groupStudents, students] = await Promise.all([
    supabase.from('sessions').select('*'),
    supabase.from('plans').select('*'),
    supabase.from('groups').select('*'),
    supabase.from('group_students').select('*'),
    supabase.from('students').select('id, name, plan_id'),
  ]);
  return {
    sessionsData: sessions.data || [],
    plansData: plans.data || [],
    groupsData: groups.data || [],
    groupStudentsData: groups.data ? groupStudents.data || [] : [],
    studentsData: students.data || [],
  };
};

const TOLERANCE = 0.05;

const sessionTime = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : new Date(d).getTime();
};
const monthKey = (d: string) => {
  const t = new Date(sessionTime(d));
  return t.getFullYear() + '-' + t.getMonth();
};

// Procura aulas pendentes (das mais antigas para as mais novas) que somem exatamente o valor pago.
// Cobre: pagar tudo o que deve, pagar os meses mais antigos, ou pagar um mês específico.
export const findSessionsForAmount = (
  option: PayerOption,
  amount: number,
  finance: FinanceData,
  anyCombination = false,
): string[] | null => {
  if (!(amount > 0)) return null;
  const subject = { id: option.id, name: option.name, isGroup: option.isGroup, plan_id: option.planId ?? null };
  const items = buildFinanceItems(subject, finance)
    .filter((i) => pendingAmount(i) > 0.009)
    .sort((x, y) => sessionTime(x.date) - sessionTime(y.date));
  if (items.length === 0) return null;

  const plan = finance.plansData.find((p: any) => p.id === option.planId);
  const monthly = !option.isGroup && plan && (plan.billing_cycle === 'mês' || plan.billing_cycle === 'pacote' || plan.type === 'Pagamento Mensal Fixo');

  // Agrupa por mês (ordem cronológica)
  const months: { key: string; items: SessionItem[]; due: number }[] = [];
  items.forEach((i) => {
    const key = monthKey(i.date);
    let m = months.find((x) => x.key === key);
    if (!m) {
      m = { key, items: [], due: 0 };
      months.push(m);
    }
    m.items.push(i);
    m.due += monthly ? 0 : pendingAmount(i);
  });
  if (monthly) months.forEach((m) => (m.due = Number(plan.price) || 0));

  // a) meses mais antigos em sequência
  let total = 0;
  const picked: string[] = [];
  for (const m of months) {
    total += m.due;
    picked.push(...m.items.map((i) => i.id));
    if (Math.abs(total - amount) <= TOLERANCE) return picked;
  }
  // b) um mês específico
  const oneMonth = months.find((m) => Math.abs(m.due - amount) <= TOLERANCE);
  if (oneMonth) return oneMonth.items.map((i) => i.id);
  if (monthly) return null;
  // c) aulas mais antigas em sequência: todas, só as individuais ou só as de dupla/grupo
  const sequence = (list: SessionItem[]) => {
    let sum = 0;
    const ids: string[] = [];
    for (const i of list) {
      sum += pendingAmount(i);
      ids.push(i.id);
      if (Math.abs(sum - amount) <= TOLERANCE) return ids;
      if (sum > amount + TOLERANCE) break;
    }
    return null;
  };
  const found =
    sequence(items) ||
    sequence(items.filter((i) => i.type === 'student')) ||
    sequence(items.filter((i) => i.type === 'group'));
  if (found || !anyCombination) return found;

  // d) qualquer combinação de aulas pendentes (as mais antigas primeiro) que some o valor pago.
  //    Só usado quando o nome de quem pagou já bate com o aluno, para evitar engano.
  const list = items.slice(0, 24);
  const values = list.map((i) => pendingAmount(i));
  const remaining: number[] = [];
  for (let k = values.length - 1, acc = 0; k >= 0; k--) remaining[k] = acc += values[k];
  let steps = 0;
  const chosen: string[] = [];
  const search = (k: number, sum: number): boolean => {
    if (Math.abs(sum - amount) <= TOLERANCE) return true;
    if (k >= list.length || sum > amount + TOLERANCE || sum + remaining[k] < amount - TOLERANCE) return false;
    if (++steps > 200_000) return false;
    chosen.push(list[k].id);
    if (search(k + 1, sum + values[k])) return true;
    chosen.pop();
    return search(k + 1, sum);
  };
  return search(0, 0) && chosen.length > 0 ? chosen : null;
};

// Nome de quem pagou comparado ao aluno, à dupla e aos alunos da dupla
const optionNameScore = (payer: string | null, option: PayerOption, options: PayerOption[]) => {
  let score = nameScore(payer, option);
  if (option.isGroup && option.memberIds?.length) {
    option.memberIds.forEach((id) => {
      const member = options.find((o) => o.id === id && !o.isGroup);
      if (member) score = Math.max(score, nameScore(payer, member));
    });
  }
  return score;
};

export const findReceiptMatch = (
  receipt: ReceiptData,
  options: PayerOption[],
  charges: PixCharge[],
  finance?: FinanceData | null,
): ReceiptMatch => {
  const amount = Number(receipt.amount) || 0;
  const byId = (id: string) => options.find((o) => o.id === id) || null;

  // 1) Cobrança Pix do mesmo valor (o caminho mais confiável)
  const sameValue = amount > 0 ? charges.filter((c) => Math.abs(c.amount - amount) < 0.01) : [];
  if (sameValue.length > 0) {
    const ranked = sameValue
      .map((c) => {
        const opt = byId(c.student_id);
        return { c, opt, score: opt ? optionNameScore(receipt.payer_name, opt, options) : 0 };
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
      sessionIds: top.c.session_ids,
    };
  }

  // 2) Nome de quem pagou + aulas pendentes que somam o valor pago.
  //    Inclui as duplas de que o pagador faz parte (ex.: ele paga as aulas em dupla com a esposa).
  const scored = options.map((o) => ({ o, score: optionNameScore(receipt.payer_name, o, options) }));
  const named = scored.filter((x) => x.score >= 0.5);

  if (finance && amount > 0) {
    const withAmount = (list: typeof scored, anyCombination: boolean) => {
      const found = list
        .map((x) => ({ ...x, ids: findSessionsForAmount(x.o, amount, finance, anyCombination) }))
        .filter((x) => x.ids && x.ids.length > 0)
        // mais parecido com o nome; no empate, o aluno antes da dupla
        .sort((a, b) => b.score - a.score || Number(a.o.isGroup) - Number(b.o.isGroup));
      // Aluno e a dupla dele podem dever exatamente as mesmas aulas: conta como um só candidato
      const seen = new Set<string>();
      return found.filter((x) => {
        const key = [...x.ids!].sort().join(',');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };

    const byNameAndValue = withAmount(named, true);
    if (byNameAndValue.length > 0) {
      const top = byNameAndValue[0];
      return {
        charge: null,
        option: top.o,
        confidence: 'alta',
        reason: top.o.isGroup
          ? 'Valor igual ao que falta pagar das aulas de ' + top.o.name + '.'
          : 'Valor igual ao que ' + top.o.name.split(' ')[0] + ' tem pendente.',
        sessionIds: top.ids!,
      };
    }

    // Ninguém com nome parecido, mas só um aluno/dupla deve exatamente esse valor
    const byValueOnly = withAmount(scored, false);
    if (byValueOnly.length === 1) {
      const top = byValueOnly[0];
      return {
        charge: null,
        option: top.o,
        confidence: 'media',
        reason: 'Só ' + top.o.name + ' tem esse valor pendente. Confira se é isso.',
        sessionIds: top.ids!,
      };
    }
  }

  // 3) Só pelo nome
  const rankedNames = named.sort((a, b) => b.score - a.score || Number(a.o.isGroup) - Number(b.o.isGroup));
  if (rankedNames.length > 0) {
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

// Confirma o pagamento: marca as aulas como pagas, guarda o comprovante e fecha a cobrança (se houver)
export const confirmReceiptPayment = async (params: {
  option: PayerOption;
  sessionIds: string[];
  receipt: ReceiptData;
  file: File;
  chargeId?: string | null;
}) => {
  const { option, sessionIds, receipt, file, chargeId } = params;
  const { data: sessions, error } = await supabase.from('sessions').select('*').in('id', sessionIds);
  if (error) throw new Error('Não foi possível carregar as aulas.');

  for (const session of sessions || []) {
    // Aluno pagando aula de dupla: marca só a parte dele. Dupla pagando: a aula inteira.
    const individualShare = !option.isGroup && session.type === 'group';
    const attendee_ids = buildPaymentUpdate(session, true, individualShare ? option.id : null);
    const { error: updateError } = await supabase.from('sessions').update({ attendee_ids }).eq('id', session.id);
    if (updateError) throw new Error('Não foi possível marcar as aulas como pagas.');
  }

  // Fecha a cobrança Pix usada e qualquer outra deste aluno que fique totalmente coberta
  try {
    const { data: charges } = await supabase
      .from('pix_charges')
      .select('id, session_ids')
      .eq('student_id', option.id)
      .eq('status', 'pendente');
    const covered = (charges || [])
      .filter((c: any) => c.id === chargeId || ((c.session_ids || []).length > 0 && c.session_ids.every((id: string) => sessionIds.includes(id))))
      .map((c: any) => c.id);
    if (covered.length > 0) {
      await supabase.from('pix_charges').update({ status: 'pago', paid_at: new Date().toISOString() }).in('id', covered);
    }
  } catch (err) {
    console.error('Erro ao atualizar cobranças Pix:', err);
  }

  if (!option.isGroup) {
    await supabase.from('students').update({ status: 'Pago' }).eq('id', option.id);
  }

  await uploadReceipt(file, {
    studentId: option.isGroup ? null : option.id,
    studentName: option.name,
    amount: receipt.amount ?? 0,
    paymentDate: receipt.date && /^\d{4}-\d{2}-\d{2}$/.test(receipt.date) ? receipt.date : todayISO(),
    description:
      'Pix' + (receipt.payer_name ? ' de ' + receipt.payer_name : '') + ' • ' + sessionIds.length + (sessionIds.length === 1 ? ' aula' : ' aulas'),
  });

  await rememberPayer(option, receipt.payer_name);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('agenda-updated'));
};
