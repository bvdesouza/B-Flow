// Pagamentos por aula.
// Uma aula guarda em attendee_ids:
//   paid: true            -> aula paga por inteiro (ex.: a dupla pagou junta)
//   paid_students: [ids]  -> alunos que já pagaram a sua parte (pagamento individual em dupla/grupo)
// Numa dupla/grupo, cada aluno presente deve a sua parte (valor da aula ÷ número de presentes).

export const getSessionAttendees = (session: any): string[] => {
  const a = session?.attendee_ids;
  if (Array.isArray(a)) return a;
  return (a && Array.isArray(a.attendees)) ? a.attendees : [];
};

export const getPaidStudents = (session: any): string[] => {
  const a = session?.attendee_ids;
  if (!a || Array.isArray(a)) return [];
  return Array.isArray(a.paid_students) ? a.paid_students : [];
};

const isSplitGroupSession = (session: any) =>
  session?.type === 'group' && getSessionAttendees(session).length > 0;

// A aula está totalmente paga?
export const isSessionFullyPaid = (session: any): boolean => {
  const a = session?.attendee_ids;
  if (a && !Array.isArray(a) && a.paid === true) return true;
  if (!isSplitGroupSession(session)) return false;
  const paid = getPaidStudents(session);
  return getSessionAttendees(session).every((id) => paid.includes(id));
};

// A parte deste aluno nesta aula está paga?
export const isSessionPaidFor = (session: any, studentId: string): boolean => {
  if (isSessionFullyPaid(session)) return true;
  return getPaidStudents(session).includes(studentId);
};

// Quanto da aula já foi pago (0 a 1)
export const getSessionPaidFraction = (session: any): number => {
  if (isSessionFullyPaid(session)) return 1;
  if (!isSplitGroupSession(session)) return 0;
  const attendees = getSessionAttendees(session);
  const paid = getPaidStudents(session);
  return attendees.filter((id) => paid.includes(id)).length / attendees.length;
};

// Novo attendee_ids ao marcar/desmarcar o pagamento.
// studentId = null -> a aula inteira (pela dupla/grupo ou aula individual)
// studentId = id   -> só a parte desse aluno numa aula de dupla/grupo
export const buildPaymentUpdate = (session: any, markAsPaid: boolean, studentId: string | null) => {
  const current = session?.attendee_ids;
  const base: any = Array.isArray(current) ? { attendees: current } : { ...(current || {}) };
  const attendees = getSessionAttendees(session);

  if (!studentId || session?.type !== 'group' || attendees.length === 0) {
    base.paid = markAsPaid;
    base.paid_students = markAsPaid ? attendees : [];
    return base;
  }

  let paid = isSessionFullyPaid(session) ? [...attendees] : [...getPaidStudents(session)];
  if (markAsPaid) {
    if (!paid.includes(studentId)) paid.push(studentId);
  } else {
    paid = paid.filter((id) => id !== studentId);
  }
  base.paid_students = paid;
  base.paid = attendees.every((id) => paid.includes(id));
  return base;
};
