let fixedTime: Date | null = null;

export function now() {
  return fixedTime
    ? new Date(fixedTime)
    : new Date();
}

export function setClock(value: Date | null) {
  fixedTime = value;
}