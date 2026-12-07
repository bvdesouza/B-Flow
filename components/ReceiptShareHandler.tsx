'use client';

import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { ReceiptImportModal } from './ReceiptImportModal';

const ACCEPTED = /^(image\/|application\/pdf)/;

// Recebe comprovantes compartilhados com o B-Flow (WhatsApp → Compartilhar → B-Flow)
// e também os abertos pelo botão "Ler comprovante" dentro do app.
export function ReceiptShareHandler() {
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const onOpen = (e: Event) => {
      const f = (e as CustomEvent<File>).detail;
      if (f) setFile(f);
    };
    window.addEventListener('open-receipt-import', onOpen);
    return () => window.removeEventListener('open-receipt-import', onOpen);
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let handle: { remove: () => Promise<void> } | null = null;
    let cancelled = false;

    import('@capgo/capacitor-share-target')
      .then(({ CapacitorShareTarget }) =>
        CapacitorShareTarget.addListener('shareReceived', async (event: any) => {
          const shared = (event?.files || []).find((f: any) => ACCEPTED.test(f?.mimeType || ''));
          if (!shared) {
            setNotice('Compartilhe a foto ou o PDF do comprovante.');
            setTimeout(() => setNotice(''), 3500);
            return;
          }
          try {
            const uri: string = shared.uri;
            const url = uri.startsWith('data:') || uri.startsWith('http') ? uri : Capacitor.convertFileSrc(uri);
            const blob = await (await fetch(url)).blob();
            const type = shared.mimeType || blob.type || 'image/jpeg';
            const ext = type === 'application/pdf' ? '.pdf' : '.jpg';
            const name = shared.name && /\.[a-z0-9]+$/i.test(shared.name) ? shared.name : (shared.name || 'comprovante') + ext;
            setFile(new File([blob], name, { type }));
          } catch (err) {
            console.error('Erro ao abrir o arquivo compartilhado:', err);
            setNotice('Não consegui abrir o arquivo compartilhado.');
            setTimeout(() => setNotice(''), 3500);
          }
        }),
      )
      .then((h) => {
        if (cancelled) h.remove();
        else handle = h;
      })
      .catch((err) => console.error('Compartilhamento indisponível:', err));

    return () => {
      cancelled = true;
      handle?.remove();
    };
  }, []);

  return (
    <>
      {notice && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] px-4 py-2.5 rounded-full bg-[#1c1c1e] text-white text-sm shadow-lg">
          {notice}
        </div>
      )}
      {file && <ReceiptImportModal key={file.name + file.size + file.lastModified} file={file} onClose={() => setFile(null)} />}
    </>
  );
}
