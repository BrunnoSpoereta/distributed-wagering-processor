// Test suites use temporary queues and explicit workers; never consume shared work.
process.env.SQS_CONSUMER_ENABLED = 'false';
process.env.BACKGROUND_WORKERS_ENABLED = 'false';
