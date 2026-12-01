import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

const app = getApps().length ? getApp() : initializeApp();
const DATABASE_ID = 'ai-studio-grupoliv-3ca82059-ff21-4f2c-84e1-bab46a09b0e5';
const db = getFirestore(app, DATABASE_ID);
const messaging = getMessaging(app);

/**
 * Envia notificação push para os dispositivos registrados no Firestore.
 */
async function sendPushToMembers({ title, body, data = {}, excludeUid = null }) {
  try {
    const snap = await db.collection('group_devices').get();
    if (snap.empty) {
      console.log('Nenhum aparelho registrado na coleção group_devices.');
      return { sent: 0, failed: 0 };
    }

    const tokens = [];
    const tokenDocIds = [];
    snap.forEach((doc) => {
      const dev = doc.data();
      if (dev && dev.token && (!excludeUid || dev.uid !== excludeUid)) {
        tokens.push(dev.token);
        tokenDocIds.push(doc.id);
      }
    });

    if (!tokens.length) {
      console.log('Nenhum token elegível após filtrar o autor da ação.');
      return { sent: 0, failed: 0 };
    }

    const response = await messaging.sendEachForMulticast({
      tokens,
      notification: {
        title,
        body,
      },
      data: {
        ...data,
        click_action: './',
        timestamp: String(Date.now()),
      },
      webpush: {
        notification: {
          title,
          body,
          icon: 'logo/icon-192.png',
          badge: 'logo/icon-192.png',
          vibrate: [120, 60, 120],
        },
        fcmOptions: {
          link: './',
        },
      },
    });

    // Limpeza de tokens inválidos ou revogados
    const staleIds = [];
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const code = resp.error?.code;
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token' ||
          code === 'messaging/invalid-argument'
        ) {
          staleIds.push(tokenDocIds[idx]);
        }
      }
    });

    if (staleIds.length) {
      console.log(`Removendo ${staleIds.length} tokens expirados...`);
      const batch = db.batch();
      staleIds.forEach((id) => batch.delete(db.collection('group_devices').doc(id)));
      await batch.commit().catch((err) => console.warn('Erro ao limpar tokens:', err));
    }

    return { sent: response.successCount, failed: response.failureCount };
  } catch (err) {
    console.error('Erro ao enviar push notifications:', err);
    return { sent: 0, failed: 0, error: err.message };
  }
}

/**
 * GATILHO POR EVENTO 1: Novos lançamentos ou alterações financeiras no livro caixa.
 */
export const onLedgerActivity = onDocumentWritten(
  {
    document: 'group_ledgers/{ledgerId}',
    database: DATABASE_ID,
  },
  async (event) => {
    if (!event.data.after.exists) return; // Documento apagado

    const afterData = event.data.after.data() || {};
    const beforeData = event.data.before.exists ? event.data.before.data() || {} : {};
    const authorUid = afterData.updatedBy || null;

    const afterAdd = afterData.add || [];
    const beforeAdd = beforeData.add || [];

    if (afterAdd.length > beforeAdd.length) {
      // Novo lançamento adicionado
      const item = afterAdd[afterAdd.length - 1] || {};
      const desc = item.fav || item.desc || 'Lançamento';
      const valorNum = Number(item.valor || 0);
      const valorStr = valorNum.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      const tipo = item.tipo === 'R' ? 'Receita' : 'Despesa';

      await sendPushToMembers({
        title: `Grupo Liv · Nova ${tipo}`,
        body: `${desc}: ${valorStr}`,
        data: { type: 'ledger', ledgerId: event.params.ledgerId },
        excludeUid: authorUid,
      });
    } else if (
      Object.keys(afterData.edit || {}).length > Object.keys(beforeData.edit || {}).length ||
      (afterData.del || []).length > (beforeData.del || []).length
    ) {
      // Modificação ou exclusão
      await sendPushToMembers({
        title: 'Grupo Liv · Financeiro atualizado',
        body: 'Uma movimentação financeira foi atualizada no grupo.',
        data: { type: 'ledger', ledgerId: event.params.ledgerId },
        excludeUid: authorUid,
      });
    }
  }
);

/**
 * GATILHO POR EVENTO 2: Alteração nos lembretes e tarefas compartilhadas.
 */
export const onRemindersActivity = onDocumentWritten(
  {
    document: 'group_reminders/{reminderId}',
    database: DATABASE_ID,
  },
  async (event) => {
    if (!event.data.after.exists || event.params.reminderId !== 'main') return;

    const afterData = event.data.after.data() || {};
    const beforeData = event.data.before.exists ? event.data.before.data() || {} : {};
    const authorUid = afterData.updatedBy || null;

    const afterFeitos = Object.keys(afterData.feitos || {}).length;
    const beforeFeitos = Object.keys(beforeData.feitos || {}).length;

    if (afterFeitos > beforeFeitos) {
      await sendPushToMembers({
        title: 'Grupo Liv · Lembrete concluído',
        body: 'Uma conta ou tarefa foi marcada como paga/feita no grupo.',
        data: { type: 'reminders' },
        excludeUid: authorUid,
      });
    } else if ((afterData.tarefas || []).length !== (beforeData.tarefas || []).length) {
      await sendPushToMembers({
        title: 'Grupo Liv · Lembretes atualizados',
        body: 'A lista de contas e lembretes do grupo foi alterada.',
        data: { type: 'reminders' },
        excludeUid: authorUid,
      });
    }
  }
);

/**
 * AGENDAMENTO HORÁRIO INTELIGENTE: Roda a cada hora (06:00 às 23:00 de Brasília)
 * e só notifica cada dispositivo no horário exato (ex: 18:00) e com a antecedência (dias) configurada.
 */
export const scheduledRemindersCheck = onSchedule(
  {
    schedule: '0 6-23 * * *',
    timeZone: 'America/Sao_Paulo',
  },
  async () => {
    const now = new Date();
    const spParts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      hour: 'numeric',
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(now);

    const getPart = (t) => Number(spParts.find((p) => p.type === t)?.value || 0);
    const horaAtual = getPart('hour');
    const diaHoje = getPart('day');
    const mesAtual = getPart('month');
    const anoAtual = getPart('year');
    const mesRef = `${anoAtual}-${String(mesAtual).padStart(2, '0')}`;
    const hojeDate = new Date(anoAtual, mesAtual - 1, diaHoje);

    console.log(`Verificação de lembretes às ${horaAtual}:00 em Brasília (Dia ${diaHoje}/${mesAtual}/${anoAtual})...`);

    const [remindersSnap, devSnap] = await Promise.all([
      db.collection('group_reminders').doc('main').get(),
      db.collection('group_devices').get(),
    ]);

    if (!remindersSnap.exists || devSnap.empty) return;

    const remindersData = remindersSnap.data() || {};
    const tarefas = remindersData.tarefas || [];
    const feitos = remindersData.feitos || {};

    const devicesToNotify = [];
    devSnap.forEach((doc) => {
      const dev = doc.data();
      if (!dev || !dev.token) return;
      const devHour = Number(String(dev.hora || '09:00').split(':')[0]);
      // Só notifica se a hora configurada no aparelho bater com a hora atual
      if (devHour === horaAtual) {
        devicesToNotify.push({ id: doc.id, ...dev });
      }
    });

    if (!devicesToNotify.length) {
      console.log(`Nenhum dispositivo configurado para receber notificações às ${horaAtual}:00.`);
      return;
    }

    for (const dev of devicesToNotify) {
      const advDias = Number(dev.dias || 0);
      const allowOverdue = Boolean(dev.atrasadas);

      const devTarefas = tarefas.filter((t) => {
        if (!t || t.ativo === false) return false;
        const chaveFeito = `${t.id}_${mesRef}`;
        if (feitos[chaveFeito]) return false;

        const diaVenc = Number(t.dia || 1);
        const vencDate = new Date(anoAtual, mesAtual - 1, diaVenc);
        const diffDias = Math.round((vencDate - hojeDate) / 864e5);

        if (diffDias < 0 && !allowOverdue) return false;
        if (diffDias > advDias) return false;
        return true;
      });

      if (!devTarefas.length) continue;

      const nomes = devTarefas.slice(0, 3).map((t) => t.nome).join(', ');
      let msg = '';
      if (devTarefas.length === 1) {
        const t = devTarefas[0];
        const diaVenc = Number(t.dia || 1);
        const vencDate = new Date(anoAtual, mesAtual - 1, diaVenc);
        const diff = Math.round((vencDate - hojeDate) / 864e5);
        const quando = diff === 0 ? 'vence hoje' : (diff < 0 ? `está atrasada (${-diff}d)` : `vence em ${diff} dias`);
        msg = `A conta "${t.nome}" ${quando}.`;
      } else {
        msg = `Você tem ${devTarefas.length} lembretes pendentes: ${nomes}${devTarefas.length > 3 ? ' e outros.' : '.'}`;
      }

      try {
        await messaging.send({
          token: dev.token,
          notification: {
            title: 'Grupo Liv · Lembretes',
            body: msg,
          },
          data: { type: 'reminders', count: String(devTarefas.length) },
          webpush: {
            notification: {
              title: 'Grupo Liv · Lembretes',
              body: msg,
              icon: 'logo/icon-192.png',
              badge: 'logo/icon-192.png',
              vibrate: [120, 60, 120],
            },
            fcmOptions: {
              link: './',
            },
          },
        });
      } catch (err) {
        console.warn(`Erro ao enviar lembrete para dispositivo ${dev.id}:`, err?.message);
        if (
          err?.code === 'messaging/registration-token-not-registered' ||
          err?.code === 'messaging/invalid-registration-token'
        ) {
          await db.collection('group_devices').doc(dev.id).delete().catch(() => {});
        }
      }
    }
  }
);

/**
 * FUNÇÃO DE TESTE: Envia um push de teste imediatamente para o próprio usuário autenticado.
 */
export const sendTestPush = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'É preciso estar autenticado para testar notificações.');
  }

  const uid = request.auth.uid;
  const snap = await db.collection('group_devices').where('uid', '==', uid).get();

  if (snap.empty) {
    return {
      success: false,
      message: 'Nenhum dispositivo encontrado para seu usuário. Ative as notificações no app primeiro.',
    };
  }

  const tokens = [];
  snap.forEach((doc) => {
    const d = doc.data();
    if (d && d.token) tokens.push(d.token);
  });

  const resp = await messaging.sendEachForMulticast({
    tokens,
    notification: {
      title: 'Grupo Liv · Teste Push',
      body: 'Notificação push funcionando com o app fechado!',
    },
    data: { type: 'test' },
    webpush: {
      notification: {
        title: 'Grupo Liv · Teste Push',
        body: 'Notificação push funcionando com o app fechado!',
        icon: 'logo/icon-192.png',
        badge: 'logo/icon-192.png',
      },
    },
  });

  return {
    success: resp.successCount > 0,
    sent: resp.successCount,
    failed: resp.failureCount,
  };
});
