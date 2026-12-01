/** Small batches share authorization; every scan keeps its existing idempotent
 * database event ID. Partial failures never discard acknowledged scans. */
export async function saveAuditScanBatch<T extends {eventId: string}, R>(tasks: T[], save: (task: T) => Promise<R>) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 20) throw Error("Invalid scan batch.");
  const results: {eventId: string; event?: R; error?: string}[] = Array(tasks.length);
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(4,tasks.length)},async()=>{
    while(cursor<tasks.length){
      const index=cursor++, task=tasks[index];
      try {results[index]={eventId:task.eventId,event:await save(task)};}
      catch(error){results[index]={eventId:task.eventId,error:error instanceof Error?error.message:"Scan not saved. Retry."};}
    }
  }));
  return results;
}
