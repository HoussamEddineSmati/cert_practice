import type { Certification } from '../../../shared/contract.js';
import type { Database } from '../db/database.js';
import type { Limits } from '../domain/limits.js';
import type { Rng } from '../domain/random.js';
import type { Clock } from '../domain/timer.js';
import type { AttemptRepository } from '../repo/attempts.js';
import type { BankRepository } from '../repo/bank.js';

export interface Services {
  db: Database;
  bank: BankRepository;
  attempts: AttemptRepository;
  certifications: ReadonlyMap<string, Certification>;
  clock: Clock;
  rng: Rng;
  examCaps: Limits['exams'];
}
