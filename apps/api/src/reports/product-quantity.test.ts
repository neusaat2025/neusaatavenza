import { beforeEach, describe, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({
  order: {findMany:vi.fn()}, product:{findMany:vi.fn()},
  stockRequest:{findMany:vi.fn()}, orderShipment:{findMany:vi.fn()},
  orderAllocation:{findMany:vi.fn()},user:{findMany:vi.fn()},
}));
vi.mock('../db.js',()=>({prisma:db}));
import { primaryOrderFulfilment, shipmentDeliveryRegister, stockRequestFulfilment } from './definitions/warehouse.js';
import type { ReportContext } from './types.js';
const ctx = {filters:{from:new Date('2026-10-01'),to:new Date('2026-11-01')},where:(extra:object)=>({tenantId:'tenant',...extra})} as ReportContext;
const bottle = {quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1};
const strip = {quantityUnit:'strip',contentQuantity:10,contentUnit:'tablet',unitVersion:1};
beforeEach(()=>vi.resetAllMocks());
describe('quantity reports preserve product presentations',()=>{
  it('keeps primary fulfilment quantities numeric and separate by line/unit',async()=>{
    db.product.findMany.mockResolvedValue([{id:'p1',name:'Syrup'},{id:'p2',name:'Tablets'}]);
    db.order.findMany.mockResolvedValue([{id:'order',orderDate:new Date('2026-10-01'),stockist:{name:'Stockist'},rep:{name:'Rep'},fulfilmentStatus:'partially_delivered',
      items:[{id:'l1',productId:'p1',quantity:3,freeQty:1,unitSnapshot:bottle},{id:'l2',productId:'p2',quantity:5,freeQty:0,unitSnapshot:strip}],
      allocations:[{lineId:'l1',quantity:2,shipmentId:'s1',state:'delivered'},{lineId:'l2',quantity:5,state:'reserved'}],shipments:[{id:'s1',status:'delivered'}]}]);
    const rows=await primaryOrderFulfilment.run(ctx);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({quantityUnit:'bottle',packContents:'100 ml per bottle',ordered:4,delivered:2,outstanding:2});
    expect(rows[1]).toMatchObject({quantityUnit:'strip',ordered:5,reserved:5,delivered:0});
    expect(db.product.findMany.mock.calls[0]?.[0].where.tenantId).toBe('tenant');
  });
  it('uses actual stock-request field names and never counts an unapproved request as approved',async()=>{
    db.stockRequest.findMany.mockResolvedValue([{reference:'SR1',createdAt:new Date(),purpose:'sample',priority:'normal',fulfilmentStatus:'waiting_for_stock',
      lines:[{name:'Syrup',productId:'p1',requested:7,approved:4,unitSnapshot:bottle},{name:'Legacy',productId:'p2',requested:9,approved:0}],
      movements:[{productId:'p1',quantity:4,receivedQty:3,state:'received'}]}]);
    const rows=await stockRequestFulfilment.run(ctx);
    expect(rows[0]).toMatchObject({quantityUnit:'bottle',requested:7,approved:4,received:3,outstanding:1});
    expect(rows[1]).toMatchObject({quantityUnit:'unit',requested:9,approved:0,received:0,outstanding:0});
  });
  it('combines batch allocations only within the same shipment line, with frozen units',async()=>{
    db.orderShipment.findMany.mockResolvedValue([{id:'s1',orderId:'o',reference:'SHIP1',actorId:'u',status:'dispatched',order:{stockist:{name:'Stockist'},items:[
      {id:'l1',product:{name:'Syrup'},unitSnapshot:bottle},{id:'l2',product:{name:'Tablets'},unitSnapshot:strip}]} }]);
    db.orderAllocation.findMany.mockResolvedValue([{shipmentId:'s1',lineId:'l1',productId:'p1',quantity:2},{shipmentId:'s1',lineId:'l1',productId:'p1',quantity:1},{shipmentId:'s1',lineId:'l2',productId:'p2',quantity:5}]);
    db.user.findMany.mockResolvedValue([]);
    const rows=await shipmentDeliveryRegister.run(ctx);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({quantityUnit:'bottle',quantity:3});
    expect(rows[1]).toMatchObject({quantityUnit:'strip',quantity:5});
  });
});
