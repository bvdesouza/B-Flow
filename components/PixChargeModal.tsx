'use client';

import { useEffect, useRef, useState } from 'react';
import { X, Copy, Check, Loader2, MessageSquare, QrCode, ChevronDown } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useFinance } from './FinanceContext';
import { PixKeyForm } from './PixKeyForm';
import { PixConfig, buildPixCode, getPixConfig, makePixTxid } from '@/lib/pix';

// Mostra *negrito* como no WhatsApp, na prévia da mensagem
function renderWhatsapp(text: string) {
  return text.split(/(\*[^*\n]+\*)/g).map((part, i) =>
    part.startsWith('*') && part.endsWith('*') && part.length > 2 ? <strong key={i}>{part.slice(1, -1)}</strong> : part,
  );
}

type Props = {
  isOpen: boolean;
  onClose: () => void;
  student: { id: string; name: string; isGroup?: boolean } | null;
  sessionIds: string[];
  amount: number;
  // Lista das aulas (datas e valores) que vai antes do Pix na mensagem
  summary?: string;
};

// Gera o Pix (QR Code + copia e cola) com a chave do personal e registra a cobrança,
// para o app reconhecer depois o comprovante desse valor.
export function PixChargeModal({ isOpen, onClose, student, sessionIds, amount, summary }: Props) {
  const { formatCurrency } = useFinance();
  const [config, setConfig] = useState<PixConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [code, setCode] = useState('');
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState<'' | 'code' | 'message'>('');
  const [showPreview, setShowPreview] = useState(true);
  const [error, setError] = useState('');
  const createdFor = useRef('');

  useEffect(() => {
    if (!isOpen) {
      setCode('');
      setQr('');
      setError('');
      createdFor.current = '';
      return;
    }
    setLoadingConfig(true);
    getPixConfig()
      .then(setConfig)
      .finally(() => setLoadingConfig(false));
  }, [isOpen]);

  // Monta o Pix e salva a cobrança assim que houver chave configurada
  useEffect(() => {
    if (!isOpen || !config || !student || amount <= 0) return;
    const signature = student.id + '|' + sessionIds.join(',') + '|' + amount.toFixed(2);
    if (createdFor.current === signature) return;
    createdFor.current = signature;

    const firstName = String(student.name || '').split(/[\s/]/)[0];
    const txid = makePixTxid();
    const pixCode = buildPixCode(config, amount, { txid, description: 'Aulas ' + firstName });
    setCode(pixCode);

    import('qrcode')
      .then((QR) => QR.toDataURL(pixCode, { margin: 1, width: 320, errorCorrectionLevel: 'M' }))
      .then(setQr)
      .catch((err) => console.error('Erro ao gerar QR Code:', err));

    supabase
      .from('pix_charges')
      .insert({
        student_id: student.id,
        student_name: student.name,
        is_group: !!student.isGroup,
        session_ids: sessionIds,
        amount: Number(amount.toFixed(2)),
        txid,
        pix_code: pixCode,
      })
      .then(({ error: insertError }) => {
        if (insertError) {
          console.error('Erro ao salvar cobrança Pix:', insertError);
          setError('O Pix foi gerado, mas a cobrança não foi salva. O reconhecimento automático do comprovante pode não funcionar.');
        }
      });
  }, [isOpen, config, student, sessionIds, amount]);

  if (!isOpen || !student) return null;

  const copyText = async (text: string, what: 'code' | 'message') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setCopied(what);
    setTimeout(() => setCopied(''), 2500);
  };

  const firstName = String(student.name || '').split(/[\s/]/)[0];
  const lessons = sessionIds.length;
  const money = 'R$ ' + amount.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const receiver = config?.name ? config.name.trim() : '';
  const message =
    `Olá, ${firstName}! Tudo bem? Segue o resumo ${lessons === 1 ? 'da aula' : 'das aulas'} 👇\n\n` +
    (summary ? summary + '\n\n' : '') +
    `━━━━━━━━━━━━━━━\n` +
    `💠 *PAGAMENTO VIA PIX*\n` +
    `💵 *Valor:* ${money}\n` +
    (receiver ? `👤 *Recebedor:* ${receiver}\n` : '') +
    `━━━━━━━━━━━━━━━\n\n` +
    `📲 Copie o código abaixo e cole em *Pix Copia e Cola* no app do seu banco. O valor já vem preenchido.\n` +
    `Depois é só me mandar o comprovante por aqui. Obrigado! 🙏\n\n` +
    code;
  const whatsappUrl = 'https://api.whatsapp.com/send?text=' + encodeURIComponent(message);
  const codeOnlyUrl = 'https://api.whatsapp.com/send?text=' + encodeURIComponent(code);

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-end sm:items-center justify-center sm:p-4">
      <div className="bg-surface w-full sm:max-w-md sm:rounded-3xl rounded-t-3xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
        <div className="p-5 bg-gradient-to-br from-[#0f766e] via-[#047857] to-[#065f46] text-white flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-wider text-white/70 font-bold">Cobrar via Pix</p>
            <h2 className="text-lg font-bold truncate">{student.name}</h2>
            <p className="text-2xl font-extrabold mt-1">{formatCurrency(amount)}</p>
            <p className="text-xs text-white/70">{lessons === 1 ? '1 aula' : lessons + ' aulas'}</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20" aria-label="Fechar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex flex-col gap-4">
          {loadingConfig ? (
            <div className="flex items-center justify-center gap-2 py-10 text-on-surface-variant">
              <Loader2 className="w-5 h-5 animate-spin" /> Carregando...
            </div>
          ) : !config ? (
            <>
              <div className="p-3 rounded-xl bg-primary/5 border border-primary/30 text-sm text-on-surface">
                Cadastre sua chave Pix uma vez. Depois, as cobranças saem com um toque.
              </div>
              <PixKeyForm compact onSaved={(cfg) => setConfig(cfg)} />
            </>
          ) : (
            <>
              <div className="flex justify-center">
                {qr ? (
                  <img src={qr} alt="QR Code Pix" className="w-56 h-56 rounded-2xl border border-outline-variant bg-white p-2" />
                ) : (
                  <div className="w-56 h-56 rounded-2xl border border-outline-variant flex items-center justify-center text-on-surface-variant">
                    <QrCode className="w-10 h-10 opacity-40" />
                  </div>
                )}
              </div>

              <div>
                <p className="text-xs font-bold text-on-surface-variant uppercase tracking-wide mb-1.5">Pix copia e cola</p>
                <div className="p-3 rounded-xl bg-surface-container text-[11px] text-on-surface break-all font-mono max-h-24 overflow-y-auto">
                  {code}
                </div>
              </div>

              {error && <p className="text-xs text-error">{error}</p>}

              <div className="rounded-2xl border border-outline-variant overflow-hidden">
                <button
                  onClick={() => setShowPreview(v => !v)}
                  className="w-full flex items-center justify-between px-3 py-2.5 text-xs font-bold text-on-surface-variant uppercase tracking-wide bg-surface-container"
                >
                  Mensagem que o aluno recebe
                  <ChevronDown className={'w-4 h-4 transition-transform ' + (showPreview ? 'rotate-180' : '')} />
                </button>
                {showPreview && (
                  <div className="p-3 bg-[#efeae2] max-h-72 overflow-y-auto">
                    <div className="ml-auto max-w-[92%] rounded-xl rounded-tr-sm bg-[#d9fdd3] px-3 py-2 shadow-sm text-[13px] leading-snug text-[#111b21] whitespace-pre-wrap break-words">
                      {renderWhatsapp(message)}
                    </div>
                  </div>
                )}
              </div>

              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 py-3.5 rounded-full bg-[#25D366] text-white font-bold text-sm shadow-sm"
              >
                <MessageSquare className="w-4 h-4" /> Enviar cobrança no WhatsApp
              </a>

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => copyText(message, 'message')}
                  className="flex items-center justify-center gap-2 py-3 rounded-full border border-outline-variant text-on-surface font-bold text-xs hover:bg-surface-container"
                >
                  {copied === 'message' ? <Check className="w-4 h-4 text-primary" /> : <Copy className="w-4 h-4" />}
                  {copied === 'message' ? 'Copiada' : 'Copiar mensagem'}
                </button>
                <button
                  onClick={() => copyText(code, 'code')}
                  className="flex items-center justify-center gap-2 py-3 rounded-full border border-outline-variant text-on-surface font-bold text-xs hover:bg-surface-container"
                >
                  {copied === 'code' ? <Check className="w-4 h-4 text-primary" /> : <Copy className="w-4 h-4" />}
                  {copied === 'code' ? 'Copiado' : 'Copiar só o código'}
                </button>
              </div>

              <a
                href={codeOnlyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-center text-xs font-bold text-primary"
              >
                Enviar só o código Pix numa mensagem separada (mais fácil de copiar)
              </a>

              <p className="text-[11px] text-on-surface-variant text-center">
                Quando o aluno mandar o comprovante, toque em <strong>Compartilhar → B-Flow</strong> no WhatsApp. O app reconhece este
                valor e marca as aulas como pagas.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
