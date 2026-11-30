import {expect,it} from 'vitest';
import {isGrePrivateVehicleRegistration} from '../packages/contracts/src/production-guides';

it.each([
  [undefined,false],
  ['',false],
  ['ABC123',false],
  ['REG00001',false],
  ['REG000001',false],
  ['REG0000001',true],
  ['ABCDEFGHIJKLMNO',true],
  ['ABCDEFGHIJKLMNOP',false],
  ['000000000',false],
  ['000000000000000',false],
  ['0000000001',true],
  ['000000000A',true],
  ['REG 000001',false],
  ['REG0000001\n',false],
  ['reg000001',false],
  ['REG-00001',false],
] as const)('validates a declared private GRE 09 registration %s as %s',(value,valid)=>{
  expect(isGrePrivateVehicleRegistration(value)).toBe(valid);
});
