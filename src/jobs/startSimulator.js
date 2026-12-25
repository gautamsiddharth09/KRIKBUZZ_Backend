import { simulator } from '../simulator/simulator.js';
import { logger } from '../config/logger.js';

/**
 * Auto-start the always-live demo match on backend initialisation.
 * The Redis lock inside each tick means a second instance starting here will
 * simply skip deliveries while the first instance remains the leader.
 */
export function autoStartSimulator(io) {
  simulator.attach(io);
  if (simulator.isRunning()) {
    logger.info('Demo simulator already running');
    return simulator;
  }
  simulator.start();
  return simulator;
}
