/**
 * A headless run never yields, so a test that plays two rivers back to back blocks its Vitest
 * worker for both, and past 60 s an update still in flight fails the whole suite ("Timeout
 * calling onTaskUpdate") with every test green. Await this between runs to let it through.
 */
export const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250));
