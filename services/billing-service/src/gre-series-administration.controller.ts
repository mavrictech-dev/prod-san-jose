import {Body,Controller,Get,Header,Param,Post,Query,Req,UseGuards} from '@nestjs/common';
import {PermissionCodes} from '@factuez/contracts';
import {JwtPermissionGuard,RequiredPermissions,type AuthenticatedRequest} from './auth/jwt-permission.guard';
import {GreSeriesAdministration} from './gre-series-administration';
@Controller('api/v1/production-guides/series')
@UseGuards(JwtPermissionGuard)
@RequiredPermissions(PermissionCodes.SUNAT_CONFIGURE)
export class GreSeriesAdministrationController {
 constructor(private readonly admin:GreSeriesAdministration){}
 @Get('administration') @Header('Cache-Control','private, no-store') list(@Query()q:unknown,@Req()r:AuthenticatedRequest){return this.admin.list(q,r);}
 @Get('administration/operations/:operationId') @Header('Cache-Control','private, no-store') recovery(@Param('operationId')id:string,@Query()q:unknown,@Req()r:AuthenticatedRequest){return this.admin.recovery(id,q,r);}
 @Post(':id/administration') @Header('Cache-Control','private, no-store') command(@Param('id')id:string,@Query()q:unknown,@Body()b:unknown,@Req()r:AuthenticatedRequest){return this.admin.command(id,q,b,r);}
}
