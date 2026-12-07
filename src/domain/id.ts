export interface IdGenerator {
  newId(): string;
}

export const cryptoIdGenerator: IdGenerator = {
  newId: () => crypto.randomUUID(),
};
