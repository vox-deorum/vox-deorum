/** Resolve once on first access, binding methods to the underlying instance. */
export function lazySingleton<T extends object>(resolve: () => T): T {
  let instance: T | undefined;
  const get = () => (instance ??= resolve());
  return new Proxy(Object.create(null), {
    get(_t, prop) {
      const target = get() as any;
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(_t, prop, value) {
      (get() as any)[prop] = value;
      return true;
    },
    has(_t, prop) {
      return prop in (get() as object);
    },
    getPrototypeOf() {
      return Object.getPrototypeOf(get());
    },
    getOwnPropertyDescriptor(_t, prop) {
      const descriptor = Object.getOwnPropertyDescriptor(get(), prop);
      if (descriptor) descriptor.configurable = true;
      return descriptor;
    },
    defineProperty(_t, prop, descriptor) {
      Object.defineProperty(get(), prop, descriptor);
      return true;
    },
    ownKeys() {
      return Reflect.ownKeys(get());
    },
  }) as T;
}
