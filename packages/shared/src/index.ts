// Shared between API and web: domain constants, zod schemas and DTO types.
export * from './domain';

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface HealthDto {
  status: 'ok';
  db: 'ok';
}

export * from './pricing';
export * from './coupons';
export * from './products';
export * from './customers';
export * from './orders';
export * from './payments';
export * from './refunds';
export * from './format';
