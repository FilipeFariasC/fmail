export interface MxResolver {
  hasMx(domain: string): Promise<boolean>;
}
