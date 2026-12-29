// 区分并发版本变更、服务不可用和操作期间的账号变更。
export class CloudMemoryError extends Error {}
export class CloudValidationError extends CloudMemoryError {}
export class CloudConflictError extends CloudMemoryError {}
export class CloudAccountError extends CloudMemoryError {}
export class AlreadyReviewedError extends CloudMemoryError {}
