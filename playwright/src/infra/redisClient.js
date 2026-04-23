/**
 * src/redisClient.js
 *
 * ioredis client used for progress pub/sub from the SQS worker.
 */

import Redis from 'ioredis';

const redis = new Redis({
  host:     process.env.REDIS_HOST     || 'localhost',
  port:     parseInt(process.env.REDIS_PORT || '6379', 10),
  password: process.env.REDIS_PASSWORD || undefined,
  retryStrategy: (times) => Math.min(times * 100, 3000),
  lazyConnect: true,
  maxRetriesPerRequest: 3,
});

redis.on('error',   (err) => console.error('[Redis] Error:', err.message));
redis.on('connect', ()    => console.log('[Redis] Connected'));

export default redis;
