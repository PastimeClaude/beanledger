import { expect, it } from 'vitest';
import { parseOrderCsv } from './index';

it.each(['','0','-1','1.5','2x','100001'])('validates built-in formats for %s', raw => {
  for (const prefix of ['Item - Name,Item - Qty\nCoffee,','internal_id,size,quantity\nCoffee,1lb,']) {
    expect(()=>parseOrderCsv(prefix+raw)).toThrow('CSV record 2 has quantity "'+raw+'"');
  }
});

it('skips non-orders and rejects oversized combined lines',()=>{
  expect(parseOrderCsv('Item - Name,Item - Qty\nDISCOUNT,\nCoffee,12')).toEqual([{productName:'Coffee',quantity:12}]);
  expect(()=>parseOrderCsv('internal_id,size,quantity\nA,1lb,100000\nA,1lb,1')).toThrow('record 3');
});
