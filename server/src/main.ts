/**
 * main.ts — run the service: `node server/src/main.ts` (settings in config.ts).
 */
import { readConfig } from './config.ts';
import { startService } from './service.ts';

const service = await startService(readConfig(), { logger: true });
const { log } = service.app;

let leaving = false;
const leave = (signal: string): void => {
  if (leaving) return;
  leaving = true;
  log.info({ signal }, 'closing');
  service.close().then(
    () => process.exit(0),
    (error: unknown) => {
      log.error({ err: error }, 'did not close cleanly');
      process.exit(1);
    },
  );
};
process.once('SIGTERM', leave);
process.once('SIGINT', leave);

try {
  await service.ready;
} catch (error) {
  // A build that could not be checked must not write to the boards: stop, and let the host restart it.
  if (!leaving) {
    log.fatal({ err: error }, 'the builds could not be checked against the open boards');
    await service.close();
    process.exit(1);
  }
}
