export class TaskError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'TaskError';
    this.code = code;
  }
}
