"use strict";
const fs = require("node:fs");
const { workerData } = require("node:worker_threads");

// A thread of its own: the query blocks the main one, IPC included. The server
// reads stdout as this one message and kills the process.
const timer = setInterval(() => {
	if (process.memoryUsage.rss() <= workerData.maxBytes) return;
	clearInterval(timer);
	try { fs.writeSync(1, workerData.message); }
	catch { process.kill(process.pid, "SIGKILL"); } // The server is gone; nobody else will stop this query.
}, 20);
