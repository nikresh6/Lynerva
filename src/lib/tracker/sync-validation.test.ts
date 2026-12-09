import {describe,it,expect} from "vitest";
import {validatedManualBatch} from "./sync-validation";
const row={id:"record",date:"2026-12-08",description:"Private record",stake:10,payout:0};
describe("private tracker batch validation",()=>{
 it("rejects invalid, duplicate and oversized batches without truncation",()=>{expect(validatedManualBatch([row])?.length).toBe(1);expect(validatedManualBatch([row,row])).toBeNull();expect(validatedManualBatch([null])).toBeNull();expect(validatedManualBatch([{...row,stake:1000000000}])).toBeNull();expect(validatedManualBatch(Array.from({length:101},(_,i)=>({...row,id:String(i)})))).toBeNull();});
});
