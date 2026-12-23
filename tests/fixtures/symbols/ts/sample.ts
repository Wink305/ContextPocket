import { add } from './math';
export interface Shape {
  kind: string;
  area(): number;
}
export type Box = { w: number; h: number };
export function squareArea(box: Box): number {
  return box.w * box.h;
}
export class Square implements Shape {
  kind = 'square';
  constructor(public size: number) {}
  area(): number {
    return squareArea({ w: this.size, h: this.size });
  }
}
