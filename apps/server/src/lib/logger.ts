import pino from 'pino';

export function createLogger(level: string, name: string) {
  const pretty = process.env.NODE_ENV === 'development';
  return pino({
    name,
    level,
    ...(pretty
      ? { transport: { target: 'pino-pretty', options: { colorize: true, ignore: 'pid,hostname' } } }
      : {}),
  });
}
export type Logger = pino.Logger;
