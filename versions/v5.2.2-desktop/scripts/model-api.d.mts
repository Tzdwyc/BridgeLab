import type { IncomingMessage, ServerResponse } from 'node:http';

export function createModelRouter(): (req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<void>;
