'use client';

import { useEffect, useState } from 'react';
import { Loader2, Check, KeyRound } from 'lucide-react';
import { PIX_KEY_TYPES, PixConfig, PixKeyType, getPixConfig, savePixConfig, validatePixConfig } from '@/lib/pix';

// Formulário da chave Pix do personal (usado nas Configurações e na primeira cobrança)
export function PixKeyForm({ onSaved, compact = false }: { onSaved?: (cfg: PixConfig) => void; compact?: boolean }) {
  const [keyType, setKeyType] = useState<PixKeyType>('celular');
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    getPixConfig()
      .then((cfg) => {
        if (!active || !cfg) return;
        setKeyType(cfg.keyType);
        setKey(cfg.key);
        setName(cfg.name);
        setCity(cfg.city);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async () => {
    const cfg: PixConfig = { key, keyType, name, city };
    const problem = validatePixConfig(cfg);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await savePixConfig(cfg);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      onSaved?.(cfg);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar a chave Pix.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-on-surface-variant py-4">
        <Loader2 className="w-4 h-4 animate-spin" /> Carregando...
      </div>
    );
  }

  const inputClass =
    'w-full px-3 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-on-surface text-sm focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20';

  return (
    <div className="flex flex-col gap-3">
      {!compact && (
        <p className="text-sm text-on-surface-variant">
          O B-Flow gera o Pix das aulas com a <strong>sua chave</strong>. O dinheiro cai direto na sua conta, sem taxa.
        </p>
      )}

      <div>
        <p className="text-xs font-bold text-on-surface-variant uppercase tracking-wide mb-1.5">Tipo de chave</p>
        <div className="flex flex-wrap gap-2">
          {PIX_KEY_TYPES.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setKeyType(t.value)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
                keyType === t.value
                  ? 'bg-primary text-on-primary border-primary'
                  : 'border-outline-variant text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wide">Chave Pix</span>
        <input
          className={inputClass}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          inputMode={keyType === 'email' || keyType === 'aleatoria' ? 'text' : 'numeric'}
          placeholder={
            keyType === 'celular' ? '(11) 99999-9999' : keyType === 'email' ? 'voce@email.com' : keyType === 'cpf' ? '000.000.000-00' : keyType === 'cnpj' ? '00.000.000/0000-00' : 'Cole a chave aleatória'
          }
        />
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wide">Nome de quem recebe</span>
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Como está no banco" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wide">Cidade</span>
          <input className={inputClass} value={city} onChange={(e) => setCity(e.target.value)} placeholder="São Paulo" />
        </label>
      </div>

      {error && <p className="text-sm text-error font-medium">{error}</p>}

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className="self-start flex items-center gap-2 px-5 py-2.5 rounded-full bg-primary text-on-primary text-sm font-bold shadow-sm hover:shadow-md disabled:opacity-50"
      >
        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <Check className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
        {saved ? 'Chave salva' : 'Salvar chave Pix'}
      </button>
    </div>
  );
}
