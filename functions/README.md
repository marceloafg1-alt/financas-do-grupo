# Cloud Functions do Grupo Liv

Este diretório contém as Firebase Cloud Functions para envio de notificações push mesmo com o aplicativo fechado.

## O que está implementado:
1. **`onLedgerActivity` (Gatilho de Evento)**: Notifica os outros membros em tempo real sempre que uma receita/despesa for adicionada ou alterada no livro caixa.
2. **`onRemindersActivity` (Gatilho de Evento)**: Notifica os membros quando uma conta for marcada como paga ou os lembretes forem alterados.
3. **`dailyScheduledReminders` (Agendamento Diário)**: Roda todo dia às 08:00 (Horário de Brasília) e envia um resumo das contas que vencem no dia.
4. **`sendTestPush`**: Função para testar o envio de notificações push para o dispositivo.

## Como publicar no Firebase:
1. No console do Firebase (https://console.firebase.google.com/project/gen-lang-client-0695224324), verifique se o plano está em **Blaze** (Pay as you go).
2. No seu computador, usando o Firebase CLI:
   ```bash
   firebase login
   firebase deploy --only functions
   ```
