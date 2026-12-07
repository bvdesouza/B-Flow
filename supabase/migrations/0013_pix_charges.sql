-- Cobranças Pix geradas pelo app (com a chave Pix do próprio personal)
-- e nomes de quem costuma pagar por cada aluno (para reconhecer comprovantes).

CREATE TABLE IF NOT EXISTS public.pix_charges (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL,          -- aluno ou dupla/grupo
  student_name TEXT,
  is_group BOOLEAN NOT NULL DEFAULT FALSE,
  session_ids TEXT[] NOT NULL DEFAULT '{}',
  amount NUMERIC NOT NULL,
  txid TEXT NOT NULL,
  pix_code TEXT,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'pago', 'cancelada')),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS pix_charges_user_status_idx ON public.pix_charges (user_id, status, created_at DESC);

ALTER TABLE public.pix_charges ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own pix charges" ON public.pix_charges
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can insert their own pix charges" ON public.pix_charges
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can update their own pix charges" ON public.pix_charges
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can delete their own pix charges" ON public.pix_charges
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Nomes que aparecem nos comprovantes de cada aluno (ex.: a mãe que paga)
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS payer_names TEXT[] NOT NULL DEFAULT '{}';
