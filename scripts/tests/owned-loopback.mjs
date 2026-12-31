/** Mock test boundary for Node TCP and IPC, including Undici's private connection pools. */
const { Server, Socket } = process.getBuiltinModule('node:net');
const installed = Symbol.for('vox-deorum.test.owned-loopback');

if (!Socket.prototype[installed]) {
  Socket.prototype[installed] = true;
  const listeners = new Set();
  const listen = Server.prototype.listen;
  const connect = Socket.prototype.connect;

  /** Record sockets opened by this process, without accepting inherited handles. */
  Server.prototype.listen = function (...args) {
    const result = listen.apply(this, args);
    const options = args[0];
    if (!options || typeof options !== 'object' ||
        (Object.hasOwn(options, 'port') && !options.reusePort && options.fd === undefined && !options.handle && !options._handle)) {
      /** Track listeners as soon as the handle is ready, including a synchronous bind. */
      const track = () => {
        listeners.add(this);
        this.once('close', () => listeners.delete(this));
      };
      if (this.listening) track();
      else this.prependOnceListener('listening', track);
    }
    return result;
  };

  /**
   * Permit only loopback to a listener that this process still owns on exactly that address. A listener on all
   * addresses is not enough: another program can hold the same port on 127.0.0.1, and then it gets the connection.
   */
  Socket.prototype.connect = function (...args) {
    // net.connect passes a normalized [options, callback]; Socket.connect also accepts positional arguments.
    const incoming = Array.isArray(args[0]) ? args[0] : args;
    const first = incoming[0];
    const options = first && typeof first === 'object' ? first
      : typeof first === 'string' && !/^\d+$/.test(first) ? { path: first }
      : { port: first, host: typeof incoming[1] === 'string' ? incoming[1] : undefined };
    const host = options.host || 'localhost';
    const allowedHosts = (host === 'localhost' ? ['127.0.0.1', '::1'] : [host]).filter(name => ['127.0.0.1', '::1'].includes(name));
    const owned = options.path ? [] : [...listeners].map(server => server.listening && server.address())
      .filter(address => address && address.port === Number(options.port)).map(({ address }) => address);
    const candidate = allowedHosts.find(name => owned.includes(name));
    if (candidate) {
      const callback = incoming.find(argument => typeof argument === 'function');
      // Use the numeric address so DNS or a custom lookup cannot change the destination.
      return connect.call(this, { ...options, host: candidate }, callback);
    }
    const hint = allowedHosts.length && owned.some(address => ['0.0.0.0', '::'].includes(address))
      ? '. This process listens there on all addresses, where another program can answer. Listen on 127.0.0.1, for Supertest with scripts/tests/loopback-server.ts'
      : '';
    const target = options.path || `${host}:${options.port}`;
    const error = Object.assign(new Error(`Mock tests cannot connect to unowned endpoint ${target}${hint}`), {
      code: 'ERR_TEST_UNOWNED_ENDPOINT',
    });
    // Let clients install their normal error listeners, as with a failed OS connection.
    queueMicrotask(() => this.destroy(error));
    return this;
  };
}
