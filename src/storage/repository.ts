import type {
  AttemptStatus,
  Broker,
  ContentType,
  FmailErrorCode,
  SendRecord,
  SourceKind,
} from "../domain/types";

export interface ReserveInput {
  sendId: string;
  idempotencyKeyHmac: string;
  requestHash: string;
  sourceKind: SourceKind;
  sourceIdentityHmac: string | null;
  senderAddressHmac: string;
  senderDomain: string;
  recipientAddressHmac: string;
  recipientDomain: string;
  contentType: ContentType;
  quotaPeriod: string;
  quotaBroker: Broker;
  globalLimit: number;
  brokerLimit: number;
  createdAt: string;
  expiresAt: string;
}

export interface InsertErrorInput {
  sendId: string;
  idempotencyKeyHmac: string;
  requestHash: string;
  sourceKind: SourceKind;
  sourceIdentityHmac: string | null;
  senderAddressHmac: string;
  senderDomain: string;
  recipientAddressHmac: string;
  recipientDomain: string;
  contentType: ContentType;
  quotaPeriod: string;
  errorCode: FmailErrorCode;
  createdAt: string;
  expiresAt: string;
}

export interface SwitchBrokerInput {
  sendId: string;
  broker: Broker;
  quotaPeriod: string;
  brokerLimit: number;
  updatedAt: string;
}

export interface AttemptInput {
  sendId: string;
  broker: Broker;
  attemptNumber: number;
  status: AttemptStatus;
  errorCode: FmailErrorCode | null;
  startedAt: string;
  finishedAt: string;
}

export type ReserveResult =
  | { kind: "reserved"; record: SendRecord }
  | { kind: "duplicate"; record: SendRecord }
  | { kind: "capacity" };

export type InsertErrorResult =
  { kind: "inserted"; record: SendRecord } | { kind: "duplicate"; record: SendRecord };

export interface SendRepository {
  findByIdempotencyKey(idempotencyKeyHmac: string): Promise<SendRecord | null>;
  reserve(input: ReserveInput): Promise<ReserveResult>;
  switchBroker(input: SwitchBrokerInput): Promise<SendRecord | null>;
  insertError(input: InsertErrorInput): Promise<InsertErrorResult>;
  recordAttempt(input: AttemptInput): Promise<void>;
  markSent(
    sendId: string,
    broker: Broker,
    providerMessageId: string,
    updatedAt: string,
  ): Promise<void>;
  markUnknown(
    sendId: string,
    broker: Broker,
    errorCode: FmailErrorCode,
    updatedAt: string,
  ): Promise<void>;
  markFailed(
    sendId: string,
    broker: Broker,
    errorCode: FmailErrorCode,
    updatedAt: string,
  ): Promise<void>;
  countCapacity(quotaPeriod: string): Promise<number>;
  deleteExpired(now: string): Promise<number>;
}
