import {expect,it} from 'vitest';
import {isGrePurchaseVehicleTuc} from '../packages/contracts/src/gre-management';

it.each([
  [undefined,false],
  ['',false],
  ['ABC123',false],
  ['REG00001',false],
  ['REG000001',true],
  ['ABCDEFGHIJKLMNO',true],
  ['ABCDEFGHIJKLMNOP',false],
  ['000000000',false],
  ['000000000000000',false],
  ['000000001',true],
  ['00000000A',true],
  ['reg000001',false],
  ['REG-00001',false],
] as const)('validates Compra TUC %s as %s',(value,valid)=>{
  expect(isGrePurchaseVehicleTuc(value)).toBe(valid);
});
