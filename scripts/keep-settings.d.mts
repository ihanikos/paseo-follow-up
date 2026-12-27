type Scene = { home: string; cli: (...args: string[]) => Promise<unknown>; call: (method: string, input?: any) => Promise<any> };
export function keepSettings<T>(scene: Scene, run: () => Promise<T>): Promise<T>;
