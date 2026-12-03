/** Bounded reads: fresh builders per page, stable order, and no partial success. */
export async function readWorkedIdRows(makeQuery: () => any): Promise<{data: any[] | null; error: {code?: string; message: string} | null}> {
  const size = 500, limit = 100000;
  const rows: any[] = [];
  const first = await makeQuery().range(0, size - 1);
  if (first.error) return {data:null,error:first.error};
  rows.push(...first.data || []);
  if ((first.data || []).length < size) return {data:rows,error:null};
  for(let start=size;start<limit;start+=size*3){
    const offsets=Array.from({length:Math.min(3,(limit-start)/size)},(_,i)=>start+i*size);
    const pages=await Promise.all(offsets.map(offset=>makeQuery().range(offset,offset+size-1)));
    for(const page of pages){
      if(page.error)return {data:null,error:page.error};
      rows.push(...page.data || []);
      if((page.data || []).length<size)return {data:rows,error:null};
    }
  }
  return {data:null,error:{message:'The result exceeds 100,000 records. Narrow the selection before continuing.'}};
}

export async function workedIdReadBatches<T, R>(items: T[], size: number, read: (batch:T[]) => Promise<R>): Promise<R[]> {
  const results:R[]=[];
  for(let start=0;start<items.length;start+=size*4){
    const batches=Array.from({length:Math.min(4,Math.ceil((items.length-start)/size))},(_,i)=>items.slice(start+i*size,start+(i+1)*size));
    results.push(...await Promise.all(batches.map(read)));
  }
  return results;
}
