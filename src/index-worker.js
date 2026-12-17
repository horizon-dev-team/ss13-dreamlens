'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {collectProject}=require('./dm');
try{parentPort.postMessage({ok:true,...collectProject(workerData.dme)});}catch(e){parentPort.postMessage({ok:false,error:String(e.stack||e)});}
