export class ApiError extends Error {
  constructor(message, status = 503, code = 'STORAGE') {
    super(message); this.name = 'ApiError'; this.status = status; this.code = code;
  }
}
