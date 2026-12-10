export type Member = { name: string; phone: string };
export type Message = {
  id: string; chatId: string; body: string; time: number; outgoing: boolean;
  status: 'waiting' | 'sent' | 'received';
};
export type Chat = {
  id: string; type: 'direct' | 'group'; name: string; members: Member[]; created: number; messages: Message[];
};
export type ChatClient = {
  ready: Promise<void>;
  createDirect(member: Member): Promise<string>;
  createGroup(name: string, members: Member[]): Promise<string>;
  send(chatId: string, text: string): Promise<void>;
  flush(): Promise<void>;
  list(): Chat[];
};
export function createChat(options: {
  nacl: unknown;
  util: unknown;
  store: { get(k: string): Promise<string>; set(k: string, v: string): Promise<void>; keys(): Promise<string[]> };
  secrets: { get(): Promise<string | null>; set(v: string): Promise<void> };
  onChange?: () => void;
}): ChatClient;
