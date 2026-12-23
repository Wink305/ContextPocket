const util = require('./util');
// function fakeCommented() {}
const text = "function fakeString() {}";
export function add(a, b) {
  return a + b;
}
export const double = (n) => add(n, n);
export class Calculator {
  constructor(base) {
    this.base = base;
  }
  run(x) {
    return this.helper(double(x));
  }
  helper(v) {
    return v + this.base;
  }
}
function localOnly() {
  return new Calculator(1).run(2);
}
