import { context, trace } from '@opentelemetry/api';

const tracer = trace.getTracer('aaa-standards-server', '0.1.0');

export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: () => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const res = await fn();
      return res;
    } catch (err) {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      throw err;
    } finally {
      span.end();
    }
  });
}

export function getActiveTraceId(): string | null {
  const active = trace.getSpan(context.active());
  return active ? active.spanContext().traceId : null;
}
