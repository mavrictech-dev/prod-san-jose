import { Module,type DynamicModule } from '@nestjs/common';
import { PrismaService } from './infrastructure/prisma.service';
import { JwtPermissionGuard } from './auth/jwt-permission.guard';
import { ProductionGuidesOwner,type ProductionGuidesBillingOptions,type ProductionGuidesBillingDb } from './production-guides-owner';
import { ProductionGuidesBillingController } from './production-guides.controller';
import {GreSeriesAdministration} from './gre-series-administration';
import {GreSeriesAdministrationController} from './gre-series-administration.controller';
import {GreManagementDrafts} from './gre-management-drafts';
import {GreManagementHistory} from './gre-management-history';
import {GreManagementDocuments} from './gre-management-documents';
import {greDerivativePin} from './gre-management-document-policy';
import {GreManagementController} from './gre-management.controller';
import { createProductionGuidesBilling,type ProductionGuidesBillingAssemblyInput } from './production-guides-assembly';
import { ProductionGuidesBillingRuntime } from './production-guides-runtime';
import { ProductionGuidesBillingPrivateController,PRODUCTION_GUIDES_BILLING_PRIVATE_PEERS } from './production-guides-private';
export const PRODUCTION_GUIDES_BILLING_OPTIONS='PRODUCTION_GUIDES_BILLING_OPTIONS';
export const PRODUCTION_GUIDES_BILLING_PROVIDERS=[{provide:ProductionGuidesOwner,inject:[PrismaService,PRODUCTION_GUIDES_BILLING_OPTIONS],useFactory:(db:PrismaService,options?:ProductionGuidesBillingOptions)=>new ProductionGuidesOwner(db as unknown as ProductionGuidesBillingDb,options)}];
export const GRE_SERIES_ADMINISTRATION_PROVIDER={provide:GreSeriesAdministration,inject:[PrismaService],useFactory:(db:PrismaService)=>new GreSeriesAdministration(db as unknown as ProductionGuidesBillingDb)};
function draftModule(db:ProductionGuidesBillingDb,owner:ProductionGuidesOwner,history:GreManagementHistory){
 return new GreManagementDrafts(db,owner,(tx,draft,request,lock)=>greDerivativePin(history,tx,draft,request,lock));
}
export const GRE_MANAGEMENT_DRAFTS_PROVIDER={provide:GreManagementDrafts,inject:[PrismaService,ProductionGuidesOwner,GreManagementHistory],
 useFactory:(db:PrismaService,owner:ProductionGuidesOwner,history:GreManagementHistory)=>draftModule(db as unknown as ProductionGuidesBillingDb,owner,history)};
export const GRE_MANAGEMENT_HISTORY_PROVIDER={provide:GreManagementHistory,inject:[PrismaService,ProductionGuidesOwner],
 useFactory:(db:PrismaService,owner:ProductionGuidesOwner)=>new GreManagementHistory(db as unknown as ProductionGuidesBillingDb,owner)};
export const GRE_MANAGEMENT_DOCUMENTS_PROVIDER={provide:GreManagementDocuments,inject:[PrismaService,GreManagementHistory,GreManagementDrafts],
 useFactory:(db:PrismaService,history:GreManagementHistory,drafts:GreManagementDrafts)=>new GreManagementDocuments(db as unknown as ProductionGuidesBillingDb,history,drafts)};
export const PRODUCTION_GUIDES_BILLING_CONTROLLERS=[ProductionGuidesBillingController,ProductionGuidesBillingPrivateController,GreSeriesAdministrationController,GreManagementController];
@Module({}) export class ProductionGuidesBillingModule {
 static native(input:ProductionGuidesBillingAssemblyInput):DynamicModule{
  const a=createProductionGuidesBilling(input),history=new GreManagementHistory(input.database,a.owner),drafts=draftModule(input.database,a.owner,history);
  return {module:ProductionGuidesBillingModule,controllers:PRODUCTION_GUIDES_BILLING_CONTROLLERS,
   providers:[JwtPermissionGuard,{provide:GreSeriesAdministration,useValue:new GreSeriesAdministration(input.database)},{provide:GreManagementDrafts,useValue:drafts},{provide:GreManagementHistory,useValue:history},{provide:GreManagementDocuments,useValue:new GreManagementDocuments(input.database,history,drafts)},{provide:ProductionGuidesOwner,useValue:a.owner},{provide:ProductionGuidesBillingRuntime,useValue:a.runtime},{provide:PRODUCTION_GUIDES_BILLING_PRIVATE_PEERS,useValue:a.privatePeers},{provide:'PRODUCTION_GUIDES_BILLING_CLEANUP',useValue:{onModuleDestroy:a.close}}],exports:[ProductionGuidesOwner,ProductionGuidesBillingRuntime]};
 }
 static register(options?:ProductionGuidesBillingOptions):DynamicModule{return {module:ProductionGuidesBillingModule,controllers:PRODUCTION_GUIDES_BILLING_CONTROLLERS,providers:[PrismaService,JwtPermissionGuard,GRE_SERIES_ADMINISTRATION_PROVIDER,GRE_MANAGEMENT_DRAFTS_PROVIDER,GRE_MANAGEMENT_HISTORY_PROVIDER,GRE_MANAGEMENT_DOCUMENTS_PROVIDER,{provide:PRODUCTION_GUIDES_BILLING_OPTIONS,useValue:options??null},{provide:PRODUCTION_GUIDES_BILLING_PRIVATE_PEERS,useValue:[]},...PRODUCTION_GUIDES_BILLING_PROVIDERS],exports:[ProductionGuidesOwner]};}
}
