'use client';

import { useEffect, useMemo, useState } from 'react';
import { X, Loader2, Sparkles, FileText, Check, AlertTriangle, ChevronRight, RefreshCcw } from 'lucide-react';
import { useFinance } from './FinanceContext';
import { StudentFinanceModal } from './StudentFinanceModal';
import {
  ReceiptData,
  PixCharge,
  PayerOption,
  readReceipt,
  loadPayerOptions,
  loadPendingCharges,
  findReceiptMatch,
  findSessionsForAmount,
  loadFinanceData,
  confirmReceiptPayment,
  rememberPayer,
} from '@/lib/receiptReader';
import type { FinanceData } from '@/lib/financeItems';

type Step = 'reading' | 'review' | 'saving' | 'done' | 'error';

const formatDateBR = (iso?: string | null) => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return d + '/' + m + '/' + y;
};

// Tela que aparece ao compartilhar um comprovante com o B-Flow (ou ao escolher um arquivo):
// a IA lê, o app sugere o aluno e as aulas, e você só confirma.
export function ReceiptImportModal({ file, onClose }: { file: File | null; onClose: () => void }) {
  const { formatCurrency } = useFinance();
  const [step, setStep] = useState<Step>('reading');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [options, setOptions] = useState<PayerOption[]>([]);
  const [charges, setCharges] = useState<PixCharge[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [reason, setReason] = useState('');
  const [confidence, setConfidence] = useState<'alta' | 'media' | 'baixa'>('baixa');
  const [financeStudent, setFinanceStudent] = useState<any>(null);
  const [finance, setFinance] = useState<FinanceData | null>(null);
  const [matchedSessions, setMatchedSessions] = useState<{ optionId: string; ids: string[] } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const previewUrl = useMemo(() => (file && file.type.startsWith('image/') ? URL.createObjectURL(file) : ''), [file]);
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  useEffect(() => {
    if (!file) return;
    let active = true;
    setStep('reading');
    setError('');
    (async () => {
      try {
        // A leitura da IA e os dados do app carregam ao mesmo tempo
        const [data, opts, pending, fin] = await Promise.all([
          readReceipt(file),
          loadPayerOptions(),
          loadPendingCharges(),
          loadFinanceData().catch(() => null),
        ]);
        if (!active) return;
        setReceipt(data);
        setOptions(opts);
        setCharges(pending);
        setFinance(fin);
        const match = findReceiptMatch(data, opts, pending, fin);
        setSelectedId(match.option?.id || '');
        setMatchedSessions(match.option && !match.charge && match.sessionIds ? { optionId: match.option.id, ids: match.sessionIds } : null);
        setReason(match.reason);
        setConfidence(match.confidence);
        setStep('review');
      } catch (err: any) {
        if (!active) return;
        setError(err?.message || 'Não foi possível ler o comprovante.');
        setStep('error');
      }
    })();
    return () => {
      active = false;
    };
  }, [file, attempt]);

  if (!file) return null;

  const selected = options.find((o) => o.id === selectedId) || null;
  const amount = Number(receipt?.amount) || 0;
  // Cobrança Pix deste aluno com o mesmo valor
  const charge = selected
    ? charges.find((c) => c.student_id === selected.id && Math.abs(c.amount - amount) < 0.01) || null
    : null;
  // Aulas pendentes deste aluno/dupla que somam o valor pago
  const sessionIds: string[] | null = charge
    ? charge.session_ids
    : selected && matchedSessions?.optionId === selected.id
      ? matchedSessions.ids
      : selected && finance
        ? findSessionsForAmount(selected, amount, finance)
        : null;

  const handleConfirm = async () => {
    if (!sessionIds || sessionIds.length === 0 || !selected || !receipt) return;
    setStep('saving');
    try {
      await confirmReceiptPayment({ option: selected, sessionIds, receipt, file, chargeId: charge?.id ?? null });
      setStep('done');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível registrar o pagamento.');
      setStep('error');
    }
  };

  const handleChooseLessons = async () => {
    if (!selected) return;
    if (receipt) rememberPayer(selected, receipt.payer_name);
    setFinanceStudent({ id: selected.id, name: selected.name, isGroup: selected.isGroup, plan_id: selected.planId ?? null });
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-end sm:items-center justify-center sm:p-4">
      <div className="bg-surface w-full sm:max-w-lg sm:rounded-3xl rounded-t-3xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
        <div className="p-5 bg-gradient-to-br from-[#0f766e] via-[#047857] to-[#065f46] text-white flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-full bg-white/15 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-wider text-white/70 font-bold">Comprovante recebido</p>
              <h2 className="text-lg font-bold truncate">Registrar pagamento</h2>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex flex-col gap-4">
          {/* Arquivo */}
          <div className="flex items-center gap-3 p-3 rounded-2xl bg-surface-container">
            {previewUrl ? (
              <img src={previewUrl} alt="Comprovante" className="w-14 h-14 rounded-xl object-cover border border-outline-variant" />
            ) : (
              <div className="w-14 h-14 rounded-xl bg-surface flex items-center justify-center border border-outline-variant">
                <FileText className="w-6 h-6 text-on-surface-variant" />
              </div>
            )}
            <div className="min-w-0">
              <p className="text-sm font-bold text-on-surface truncate">{file.name || 'Comprovante'}</p>
              <p className="text-xs text-on-surface-variant">{file.type === 'application/pdf' ? 'PDF' : 'Imagem'}</p>
            </div>
          </div>

          {step === 'reading' && (
            <div className="flex flex-col items-center gap-3 py-8 text-on-surface-variant">
              <Loader2 className="w-7 h-7 animate-spin text-primary" />
              <p className="text-sm font-medium">Lendo o comprovante...</p>
            </div>
          )}

          {step === 'error' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-start gap-2 p-3 rounded-xl bg-error-container text-on-error-container text-sm">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
              </div>
              <button
                onClick={() => setAttempt((n) => n + 1)}
                className="self-start flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-sm font-bold"
              >
                <RefreshCcw className="w-4 h-4" /> Tentar de novo
              </button>
            </div>
          )}

          {step === 'done' && (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
                <Check className="w-7 h-7 text-primary" />
              </div>
              <p className="text-base font-bold text-on-surface">Pagamento registrado!</p>
              <p className="text-sm text-on-surface-variant">
                {selected?.name}: {sessionIds ? sessionIds.length : ''} {sessionIds && sessionIds.length === 1 ? 'aula paga' : 'aulas pagas'}. O comprovante foi guardado em Comprovantes.
              </p>
              <button onClick={onClose} className="mt-2 px-6 py-2.5 rounded-full bg-primary text-on-primary font-bold text-sm">
                Fechar
              </button>
            </div>
          )}

          {(step === 'review' || step === 'saving') && receipt && (
            <>
              {!receipt.is_receipt && (
                <div className="flex items-start gap-2 p-3 rounded-xl bg-[#fef3c7] text-[#92400e] text-sm">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> Isso não parece um comprovante de pagamento. Confira antes de continuar.
                </div>
              )}

              {/* O que a IA leu */}
              <div className="grid grid-cols-2 gap-2">
                <div className="p-3 rounded-2xl border border-outline-variant">
                  <p className="text-[11px] uppercase font-bold text-on-surface-variant">Valor</p>
                  <p className="text-lg font-extrabold text-on-surface">{amount > 0 ? formatCurrency(amount) : '—'}</p>
                </div>
                <div className="p-3 rounded-2xl border border-outline-variant">
                  <p className="text-[11px] uppercase font-bold text-on-surface-variant">Data</p>
                  <p className="text-lg font-extrabold text-on-surface">{formatDateBR(receipt.date)}</p>
                </div>
                <div className="p-3 rounded-2xl border border-outline-variant col-span-2">
                  <p className="text-[11px] uppercase font-bold text-on-surface-variant">Quem pagou</p>
                  <p className="text-sm font-bold text-on-surface">{receipt.payer_name || '—'}</p>
                  {receipt.bank && <p className="text-xs text-on-surface-variant">{receipt.bank}</p>}
                </div>
              </div>

              {/* Aluno */}
              <div className="flex flex-col gap-1.5">
                <p className="text-xs font-bold text-on-surface-variant uppercase tracking-wide">Aluno</p>
                <select
                  value={selectedId}
                  onChange={(e) => {
                    setSelectedId(e.target.value);
                    setReason('');
                  }}
                  className="w-full px-3 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-on-surface text-sm"
                >
                  <option value="">Escolha o aluno...</option>
                  {options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                      {o.isGroup ? ' (dupla/grupo)' : ''}
                    </option>
                  ))}
                </select>
                {reason && (
                  <p className={`text-xs ${confidence === 'baixa' ? 'text-[#b45309]' : 'text-primary'} font-medium`}>{reason}</p>
                )}
              </div>

              {selected && charge ? (
                <div className="p-3 rounded-2xl bg-primary/5 border border-primary/30">
                  <p className="text-sm font-bold text-on-surface">Cobrança Pix encontrada</p>
                  <p className="text-xs text-on-surface-variant">
                    {formatCurrency(charge.amount)} • {charge.session_ids.length} {charge.session_ids.length === 1 ? 'aula' : 'aulas'} • gerada em{' '}
                    {formatDateBR(charge.created_at)}
                  </p>
                </div>
              ) : selected && sessionIds && sessionIds.length > 0 ? (
                <div className="p-3 rounded-2xl bg-primary/5 border border-primary/30">
                  <p className="text-sm font-bold text-on-surface">
                    {sessionIds.length} {sessionIds.length === 1 ? 'aula pendente soma' : 'aulas pendentes somam'} {formatCurrency(amount)}
                  </p>
                  <p className="text-xs text-on-surface-variant">
                    {selected.isGroup ? 'Aulas da dupla/grupo ' + selected.name + '.' : 'Aulas de ' + selected.name + ' (inclui a parte dele nas aulas em dupla).'}
                  </p>
                </div>
              ) : selected ? (
                <p className="text-xs text-on-surface-variant">
                  Não achei aulas pendentes de {selected.name} que somem esse valor. Escolha as aulas que este pagamento cobre.
                </p>
              ) : null}

              <div className="flex flex-col gap-2 pt-1">
                {selected && sessionIds && sessionIds.length > 0 && (
                  <button
                    onClick={handleConfirm}
                    disabled={step === 'saving'}
                    className="flex items-center justify-center gap-2 py-3 rounded-full bg-primary text-on-primary font-bold text-sm shadow-sm disabled:opacity-50"
                  >
                    {step === 'saving' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    Confirmar pagamento
                  </button>
                )}
                {selected && (
                  <button
                    onClick={handleChooseLessons}
                    disabled={step === 'saving'}
                    className={`flex items-center justify-center gap-2 py-3 rounded-full font-bold text-sm disabled:opacity-50 ${
                      sessionIds && sessionIds.length > 0 ? 'border border-outline-variant text-on-surface-variant' : 'bg-primary text-on-primary shadow-sm'
                    }`}
                  >
                    {sessionIds && sessionIds.length > 0 ? 'Escolher outras aulas' : 'Escolher as aulas pagas'} <ChevronRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <StudentFinanceModal
        isOpen={!!financeStudent}
        student={financeStudent}
        initialReceiptFile={file}
        autoSelectAmount={amount > 0 ? amount : null}
        onClose={() => setFinanceStudent(null)}
        onSuccess={() => {
          window.dispatchEvent(new CustomEvent('agenda-updated'));
          setFinanceStudent(null);
          onClose();
        }}
      />
    </div>
  );
}
