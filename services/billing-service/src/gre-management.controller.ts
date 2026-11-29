import {Body,Controller,Get,Param,Post,Query,Req,Res,UseGuards} from '@nestjs/common';
import {GRE_MANAGEMENT_PATH} from '@factuez/contracts';
import type {GreHistoryKind} from '@factuez/contracts';
import type {IncomingMessage} from 'node:http';
import {JwtPermissionGuard} from './auth/jwt-permission.guard';
import {GreManagementDrafts} from './gre-management-drafts';
import {GreManagementHistory} from './gre-management-history';
import {GreManagementDocuments} from './gre-management-documents';
import type {GreManagementRequest} from './gre-management-store';
import {managementQuery,managementUuid} from './gre-management-validation';

@Controller(GRE_MANAGEMENT_PATH)
@UseGuards(JwtPermissionGuard)
export class GreManagementController {
  constructor(private readonly drafts:GreManagementDrafts,private readonly history:GreManagementHistory,private readonly management:GreManagementDocuments) {}

  @Get('documents')
  documents(@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.history.list(query,request);
  }
  @Get('documents/:id')
  document(@Param('id') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.history.detail(managementQuery(query).companyId,id,request);
  }
  @Get('documents/:id/originals/:kind')
  async original(@Param('id') id:string,@Param('kind') kind:GreHistoryKind,@Query() query:unknown,@Req() request:GreManagementRequest,
    @Res() response:{set(headers:Record<string,string>):void;send(bytes:Buffer):void}) {
    const file=await this.history.download(managementQuery(query).companyId,id,kind,request);
    response.set({'Content-Type':file.mediaType,'Content-Disposition':'attachment; filename="'+file.name+'"',
      'Content-Length':String(file.bytes.length),'X-Content-SHA256':file.sha256,'X-Content-Type-Options':'nosniff','Content-Security-Policy':'sandbox'});
    response.send(file.bytes);
  }
  @Get('documents/:id/history')
  historyEntries(@Param('id') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.management.entries(query,id,request);
  }
  @Post('documents/:id/correction-draft')
  correction(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.management.derivative(managementQuery(query).companyId,id,'CORRECTION',body,request);
  }
  @Post('documents/:id/replacement-draft')
  replacement(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.management.derivative(managementQuery(query).companyId,id,'REPLACEMENT',body,request);
  }
  @Post('documents/:id/entries')
  report(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.management.reportEntry(managementQuery(query).companyId,id,body,request);
  }
  @Post('documents/:id/evidence')
  upload(@Param('id') id:string,@Query() query:unknown,@Req() request:GreManagementRequest&IncomingMessage) {
    return this.management.upload(query,id,request);
  }
  @Get('documents/:id/evidence/:evidenceId')
  async attachment(@Param('id') id:string,@Param('evidenceId') evidenceId:string,@Query() query:unknown,@Req() request:GreManagementRequest,
    @Res() response:{set(headers:Record<string,string>):void;send(bytes:Buffer):void}) {
    const file=await this.management.evidence(managementQuery(query).companyId,id,evidenceId,request);
    response.set({'Content-Type':file.mediaType,'Content-Disposition':'attachment; filename="'+file.fileName+'"',
      'Content-Length':String(file.bytes.length),'X-Content-SHA256':file.sha256,'X-Content-Type-Options':'nosniff','Content-Security-Policy':'sandbox'});
    response.send(file.bytes);
  }

  @Get('drafts')
  list(@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.list(query,request);
  }
  @Post('drafts')
  create(@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.create(managementQuery(query).companyId,body,request);
  }
  @Get('drafts/:id')
  detail(@Param('id') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.detail(managementQuery(query).companyId,id,request);
  }
  @Get('drafts/:id/versions')
  versions(@Param('id') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    const {companyId,raw}=managementQuery(query,['cursor']);
    return this.drafts.versions(companyId,id,raw.cursor===undefined?undefined:managementUuid(raw.cursor,'cursor'),request);
  }
  @Post('drafts/:id/edit')
  edit(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.mutate(managementQuery(query).companyId,id,'EDIT',body,request);
  }
  @Post('drafts/:id/duplicate')
  duplicate(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.mutate(managementQuery(query).companyId,id,'DUPLICATE',body,request);
  }
  @Post('drafts/:id/archive')
  archive(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.mutate(managementQuery(query).companyId,id,'ARCHIVE',body,request);
  }
  @Post('drafts/:id/restore')
  restore(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.mutate(managementQuery(query).companyId,id,'RESTORE',body,request);
  }
  @Get('drafts/:id/review')
  review(@Param('id') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.review(managementQuery(query).companyId,id,request);
  }
  @Post('drafts/:id/confirm')
  async confirm(@Param('id') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest,
    @Res({passthrough:true}) response:{status(code:number):unknown}) {
    const result=await this.drafts.confirm(managementQuery(query).companyId,id,body,request);
    response.status(result.state==='FROZEN'?202:200);
    return result;
  }
  @Get('attempts/:operationId')
  attempt(@Param('operationId') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.attempt(managementQuery(query).companyId,id,request);
  }
  @Post('attempts/:operationId/reconcile')
  reconcile(@Param('operationId') id:string,@Query() query:unknown,@Body() body:unknown,@Req() request:GreManagementRequest) {
    return this.drafts.reconcile(managementQuery(query).companyId,id,body,request);
  }
  @Get('commands/:operationId')
  command(@Param('operationId') id:string,@Query() query:unknown,@Req() request:GreManagementRequest) {
    return this.management.recover(managementQuery(query).companyId,id,request);
  }
}
