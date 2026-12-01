import { connect } from 'cloudflare:sockets';

export interface ImapSocket {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly opened: Promise<unknown>;
  close(): Promise<void>;
  startTls(): ImapSocket;
}

export interface SocketConnector {
  connect(
    address: { hostname: string; port: number },
    options: { secureTransport: 'on' | 'off' | 'starttls'; allowHalfOpen: boolean },
  ): ImapSocket;
}

export const cloudflareSocketConnector: SocketConnector = {
  connect(address, options) {
    return connect(address, options) as unknown as ImapSocket;
  },
};
