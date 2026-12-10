// Valores de cada aula para um aluno ou dupla/grupo (usado na tela do $ e na leitura de comprovantes)
import { isSessionFullyPaid, isSessionPaidFor, getPaidStudents } from './payments';

export type SessionItem = {
  id: string;
  date: string;
  status: string;
  paid: boolean;
  amount: number;
  type: string;
  groupName?: string;
  attendee_ids: any;
  attended: boolean;
  receipt?: string;
  academia?: { perStudent: boolean; count: number };
  // Dupla/grupo: quantos presentes já pagaram a sua parte
  partialPaid?: { paid: number; total: number };
};

export type FinanceData = {
  sessionsData: any[];
  plansData: any[];
  groupsData: any[];
  groupStudentsData: any[] | null;
  studentsData: any[] | null;
};

export const buildFinanceItems = (student: any, data: FinanceData): SessionItem[] => {
  const { sessionsData, plansData, groupsData, groupStudentsData, studentsData } = data;
  const studentGroups = groupStudentsData?.filter(gs => gs.student_id === student.id).map(gs => gs.group_id) || [];
  const studentPlan = plansData.find(p => p.id === student.plan_id);

  const items: SessionItem[] = [];

  sessionsData.forEach(s => {
    if (s.status !== 'completed' && s.status !== 'replaced') return;

    let attendees: string[] = [];
    let isPaid = student.isGroup ? isSessionFullyPaid(s) : isSessionPaidFor(s, student.id);
    let additionalValue = s.attendee_ids?.additional_value || 0;

    if (Array.isArray(s.attendee_ids)) {
      attendees = s.attendee_ids;
    } else if (s.attendee_ids) {
      attendees = s.attendee_ids.attendees || [];
    }

    let isRelevant = false;
    let sessionAmount = 0;
    let groupName = '';

    if (student.isGroup) {
      if (s.type === 'group' && s.reference_id === student.id) {
        isRelevant = true;
        let baseAmount = 0;
        const thisGroup = groupsData.find(g => g.id === student.id);
        const gPlan = plansData.find(p => p.id === (thisGroup?.plan_id ?? student.plan_id));
        if (thisGroup?.class_category === 'academia') {
          // Professor de sala: recebe por aula dada (x duração) ou por aluno que foi na aula
          const perStudent = !!gPlan && (gPlan.billing_cycle === 'aluno' || gPlan.type === 'Pagamento por aluno');
          const count = Number(s.attendee_ids?.academia_count) || attendees.length;
          if (gPlan) {
            baseAmount = perStudent
              ? Number(gPlan.price) * count
              : (gPlan.billing_cycle === 'aula' || gPlan.type === 'Pagamento por aula')
                ? Number(gPlan.price) * (Number(thisGroup.duration) || 1)
                : Number(gPlan.price);
          }
          items.push({
            id: s.id,
            date: s.date,
            status: s.status,
            paid: isPaid,
            amount: baseAmount + Number(additionalValue),
            type: s.type,
            groupName: student.name,
            attendee_ids: s.attendee_ids,
            attended: true,
            receipt: s.attendee_ids?.receipt || undefined,
            academia: { perStudent, count },
          });
          return;
        }
        if (attendees.length > 1) {
          const gPlan = plansData.find(p => p.id === student.plan_id);
          if (gPlan) baseAmount = Number(gPlan.price);
        } else if (attendees.length === 1) {
          const attStudent = studentsData?.find(st => st.id === attendees[0]);
          if (attStudent) {
            const sPlan = plansData.find(p => p.id === attStudent.plan_id);
            if (sPlan) baseAmount = Number(sPlan.price);
          }
        }
        sessionAmount = baseAmount + Number(additionalValue);
        let receiptUrl = s.attendee_ids?.receipt || undefined;
        items.push({
          id: s.id,
          date: s.date,
          status: s.status,
          paid: isPaid,
          amount: sessionAmount,
          type: s.type,
          groupName: student.name,
          attendee_ids: s.attendee_ids,
          attended: attendees.length > 0,
          receipt: receiptUrl,
          partialPaid: !isPaid && attendees.length > 1 && getPaidStudents(s).length > 0
            ? { paid: attendees.filter(id => getPaidStudents(s).includes(id)).length, total: attendees.length }
            : undefined,
        });
      }
    } else {
      if (s.type === 'student' && s.reference_id === student.id) {
        isRelevant = true;
        if (studentPlan) {
          sessionAmount = Number(studentPlan.price);
        }
        sessionAmount += Number(additionalValue);
      } else if (s.type === 'group' && studentGroups.includes(s.reference_id)) {
        // If group is not academia and student is in attendees (or it's a fixed group)
        const group = groupsData.find(g => g.id === s.reference_id);
        const gPlan = plansData.find(p => p.id === group?.plan_id);
        
        if (group && gPlan) {
          groupName = group.name;
          if (group.class_category === 'academia') {
            // Not relevant for individual finance typically, but if needed, we add it.
          } else {
            isRelevant = true;
            if (attendees.length === 1 && attendees[0] === student.id) {
               sessionAmount = studentPlan ? Number(studentPlan.price) : Number(gPlan.price);
            } else if (attendees.includes(student.id)) {
               // Cada aluno da dupla/grupo paga a sua parte da aula
               sessionAmount = Number(gPlan.price) / attendees.length;
            }
          }
        }
        sessionAmount += attendees.length > 1 && attendees.includes(student.id)
          ? Number(additionalValue) / attendees.length
          : Number(additionalValue);
      }

      if (isRelevant) {
        let receiptUrl = s.attendee_ids?.student_receipts?.[student.id] || s.attendee_ids?.receipt || undefined;
        items.push({
          id: s.id,
          date: s.date,
          status: s.status,
          paid: isPaid,
          amount: sessionAmount,
          type: s.type,
          groupName,
          attendee_ids: s.attendee_ids,
          attended: attendees.includes(student.id),
          receipt: receiptUrl
        });
      }
    }
  });

  return items;
};

// Quanto ainda falta pagar desta aula
export const pendingAmount = (item: SessionItem) =>
  item.paid ? 0 : (Number(item.amount) || 0) * (1 - (item.partialPaid ? item.partialPaid.paid / item.partialPaid.total : 0));
