import { createBookings } from './bookings.js';
import { createNotifier } from './notify.js';
import { createSweep } from './sweep.js';
import { createWaitlist } from './waitlist.js';

export function createCore({ pool, jobs, clock = () => new Date(), channels = {}, sms = null, publicUrl = '', holdUntil, log }) {
  const notifier = createNotifier({ pool, clock, jobs, channels, sms, publicUrl, log });
  const { notify } = notifier;
  const waitlist = createWaitlist({ pool, clock, jobs, notifier, holdUntil });
  notifier.hooks.undelivered = waitlist.undelivered;
  const bookings = createBookings({ pool, clock, notify, waitlist });
  const sweep = createSweep({ pool, clock, notify, waitlist, bookings, notifier, log });
  const handlers = {
    'offer-expire': (d) => waitlist.expireOffer(d.id),
    'freed-wake': (d) => waitlist.wake(d.id),
    deliver: () => notifier.deliverDue(),
    sweep: () => sweep.run(),
  };
  return { pool, clock, channels, notifier, notify, waitlist, bookings, sweep, handlers };
}
