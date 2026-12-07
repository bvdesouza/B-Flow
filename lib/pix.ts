import { supabase } from './supabase';

// Gera o código Pix "copia e cola" (BR Code / EMV) com a chave do próprio personal.
// O dinheiro cai direto na conta do personal, sem intermediário e sem taxa.

export type PixKeyType = 'cpf' | 'cnpj' | 'celular' | 'email' | 'aleatoria';

export type PixConfig = {
  key: string;
  keyType: PixKeyType;
  name: string; // nome de quem recebe (como está no banco)
  city: string; // cidade de quem recebe
};

export const PIX_KEY_TYPES: { value: PixKeyType; label: string }[] = [
  { value: 'celular', label: 'Celular' },
  { value: 'cpf', label: 'CPF' },
  { value: 'email', label: 'E-mail' },
  { value: 'cnpj', label: 'CNPJ' },
  { value: 'aleatoria', label: 'Chave aleatória' },
];

const onlyDigits = (s: string) => (s || '').replace(/\D/g, '');

// Remove acentos e caracteres que alguns bancos não aceitam no QR Code
const clean = (s: string, max: number) =>
  (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 .\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export const normalizePixKey = (key: string, type: PixKeyType): string => {
  const k = (key || '').trim();
  switch (type) {
    case 'cpf':
    case 'cnpj':
      return onlyDigits(k);
    case 'celular': {
      let d = onlyDigits(k);
      if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
      return '+55' + d;
    }
    case 'email':
      return k.toLowerCase();
    default:
      return k;
  }
};

export const validatePixConfig = (cfg: Partial<PixConfig>): string | null => {
  if (!cfg.key || !cfg.keyType) return 'Informe a sua chave Pix.';
  const key = normalizePixKey(cfg.key, cfg.keyType);
  if (cfg.keyType === 'cpf' && key.length !== 11) return 'O CPF precisa ter 11 números.';
  if (cfg.keyType === 'cnpj' && key.length !== 14) return 'O CNPJ precisa ter 14 números.';
  if (cfg.keyType === 'celular' && !/^\+55\d{10,11}$/.test(key)) return 'Informe o celular com DDD.';
  if (cfg.keyType === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(key)) return 'E-mail inválido.';
  if (cfg.keyType === 'aleatoria' && key.length < 32) return 'Chave aleatória inválida.';
  if (!clean(cfg.name || '', 25)) return 'Informe o nome de quem recebe.';
  if (!clean(cfg.city || '', 15)) return 'Informe a sua cidade.';
  return null;
};

const field = (id: string, value: string) => id + String(value.length).padStart(2, '0') + value;

// CRC16-CCITT (polinômio 0x1021, início 0xFFFF), exigido pelo padrão do Pix
const crc16 = (payload: string) => {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
};

// Identificador da cobrança: só letras e números, até 25 caracteres
export const makePixTxid = () =>
  ('BFLOW' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).toUpperCase().slice(0, 25);

export const buildPixCode = (
  cfg: PixConfig,
  amount: number,
  opts: { txid?: string; description?: string } = {},
): string => {
  const key = normalizePixKey(cfg.key, cfg.keyType);
  let description = clean(opts.description || '', 40);
  // O campo da conta (26) tem no máximo 99 caracteres
  const base = field('00', 'br.gov.bcb.pix') + field('01', key);
  if (description && (base + field('02', description)).length > 99) description = '';
  const account = base + (description ? field('02', description) : '');

  const txid = (opts.txid || '***').replace(/[^A-Za-z0-9*]/g, '').slice(0, 25) || '***';

  const payload =
    field('00', '01') +
    field('26', account) +
    field('52', '0000') +
    field('53', '986') +
    (amount > 0 ? field('54', amount.toFixed(2)) : '') +
    field('58', 'BR') +
    field('59', clean(cfg.name, 25).toUpperCase()) +
    field('60', clean(cfg.city, 15).toUpperCase()) +
    field('62', field('05', txid)) +
    '6304';

  return payload + crc16(payload);
};

// ---- Configuração do Pix do personal (guardada no perfil do usuário) ----

export const getPixConfig = async (): Promise<PixConfig | null> => {
  const { data } = await supabase.auth.getUser();
  const pix = data?.user?.user_metadata?.pix;
  if (!pix || !pix.key || !pix.keyType) return null;
  return { key: pix.key, keyType: pix.keyType, name: pix.name || '', city: pix.city || '' };
};

export const savePixConfig = async (cfg: PixConfig) => {
  const error = validatePixConfig(cfg);
  if (error) throw new Error(error);
  const { error: saveError } = await supabase.auth.updateUser({
    data: { pix: { key: cfg.key.trim(), keyType: cfg.keyType, name: cfg.name.trim(), city: cfg.city.trim() } },
  });
  if (saveError) throw saveError;
};
