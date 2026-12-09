// Pocketling on ThreeRT (port of Pocketling by Kevin Ngo, https://x.com/kevin_t_ngo,
// https://github.com/kevintngo/pocketling, MIT): one door for raw WGSL functions into TSL.
// three's wgslFn takes other wgslFn / code() nodes as includes at run time; its typings only
// half know that, and its results are untyped nodes anyway, so they are `any` here.
import { code as _code, wgslFn as _wgslFn } from 'three/tsl';

export type WgslCall = (args: Record<string, unknown>) => any;
export const wgsl = (src: string, includes: unknown[] = []): WgslCall => _wgslFn(src, includes as any) as unknown as WgslCall;
export const code = (src: string, includes: unknown[] = []): any => _code(src, includes as any);
