import { SeatifyError } from "./errors.ts";

// A TypeScript type does not check an answer, so an answer without a required field would look like a
// real answer. Each method fails with unreadableAnswer when the field has another type.
export class AnswerObject {
  readonly #fields: Record<string, unknown>;

  constructor(value: unknown) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw unreadableAnswer();
    }
    this.#fields = value as Record<string, unknown>;
  }

  text(name: string): string {
    return required(this.textOrNull(name));
  }

  textOrNull(name: string): string | null {
    const value = this.#fields[name] ?? null;
    if (value !== null && typeof value !== "string") {
      throw unreadableAnswer();
    }
    return value;
  }

  boolean(name: string): boolean {
    return required(this.booleanOrNull(name));
  }

  booleanOrNull(name: string): boolean | null {
    const value = this.#fields[name] ?? null;
    if (value !== null && typeof value !== "boolean") {
      throw unreadableAnswer();
    }
    return value;
  }

  number(name: string): number {
    return required(this.numberOrNull(name));
  }

  numberOrNull(name: string): number | null {
    const value = this.#fields[name] ?? null;
    if (value !== null && typeof value !== "number") {
      throw unreadableAnswer();
    }
    return value;
  }

  milliseconds(name: string): number {
    return this.number(name) * 1000;
  }

  millisecondsOrNull(name: string): number | null {
    const seconds = this.numberOrNull(name);
    return seconds === null ? null : seconds * 1000;
  }

  date(name: string): Date {
    return required(this.dateOrNull(name));
  }

  dateOrNull(name: string): Date | null {
    const value = this.textOrNull(name);
    if (value === null) {
      return null;
    }

    // The Date class also reads other formats, and it reads them in the time zone of the device.
    const date = new Date(value);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) ||
      Number.isNaN(date.getTime())
    ) {
      throw unreadableAnswer();
    }
    return date;
  }

  object(name: string): AnswerObject {
    return new AnswerObject(this.#fields[name]);
  }

  objectOrNull(name: string): AnswerObject | null {
    const value = this.#fields[name] ?? null;
    return value === null ? null : new AnswerObject(value);
  }

  objects(name: string): AnswerObject[] {
    const values = this.#fields[name];
    if (!Array.isArray(values)) {
      throw unreadableAnswer();
    }
    return values.map((value) => new AnswerObject(value));
  }
}

function required<T>(value: T | null): T {
  if (value === null) {
    throw unreadableAnswer();
  }
  return value;
}

export function unreadableAnswer(): SeatifyError {
  return new SeatifyError("unreadableAnswer", "The answer cannot be read.");
}
