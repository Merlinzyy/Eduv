import { createAppServer } from './server/server.js';
import { createStorageService } from './server/services/storageService.js';
import { createPaymentService } from './server/services/paymentService.js';
import { createChatRouter } from './server/routes/chat.js';
import { createClassesRouter } from './server/routes/classes.js';
import { createPaymentsRouter } from './server/routes/payments.js';
import { createReviewsRouter } from './server/routes/reviews.js';
import { initChatSocket } from './server/socket/chatSocket.js';
import { processAttendanceNotifications } from './server/services/attendanceService.js';

export async function startEduvServer(options = {}) {
  return createAppServer({
    ...options,
    attachExtraRoutes: async (app, ctx) => {
      const storageService = createStorageService(ctx);
      const paymentService = createPaymentService(ctx);
      ctx.storageService = storageService;
      ctx.paymentService = paymentService;

      initChatSocket(ctx);

      app.use('/api', createChatRouter(ctx));
      app.use('/api', createClassesRouter(ctx));
      app.use('/api', createPaymentsRouter(ctx));
      app.use('/api', createReviewsRouter(ctx));
      let checking = null;
      const checkAttendance = () => {
        if (checking) return checking;
        checking = processAttendanceNotifications(ctx)
          .catch(error => console.error('[Attendance reminders]', error.message))
          .finally(() => { checking = null; });
        return checking;
      };
      const timer = setInterval(checkAttendance, 60_000);
      timer.unref();
      ctx.closeTasks.push(async () => { clearInterval(timer); await checking; });
      await checkAttendance();
    },
  });
}

// Start server when executed directly (e.g. `node server.mjs` or `npm start`)
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const instance = await startEduvServer();
  const { port, host } = instance.env;
  instance.httpServer.listen(port, host, () => {
    const addr = instance.httpServer.address();
    console.log(`EduV · http://${host}:${addr.port} (DB: ${instance.db.dialect})`);
  });
}
