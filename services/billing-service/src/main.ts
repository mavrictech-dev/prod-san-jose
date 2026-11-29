import {startNativeGreListener} from '@factuez/service-access';
import 'reflect-metadata';
import {ApiProblemFilter} from '@factuez/service-access/dist/api-problem.filter';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {GRE_MANAGEMENT_PATH} from '@factuez/contracts';

async function bootstrap() {
  if (process.env.BILLING_B2B_STANDALONE === 'true') {
    const { bootstrapBillingB2b, reportBillingHostStartupFailure } = await import('./b2b/main');
    await bootstrapBillingB2b().catch(reportBillingHostStartupFailure);
    return;
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useGlobalFilters(new ApiProblemFilter());
  app.use(GRE_MANAGEMENT_PATH,(_request:unknown,response:{setHeader(name:string,value:string):void},next:()=>void)=>{
    response.setHeader('Cache-Control','private, no-store');
    next();
  });
  // Logo original <=256 KB codificado en base64; DTOs siguen acotados por campo.
  app.useBodyParser('json', { limit: '512kb' });
  app.enableShutdownHooks();
  await app.init();
  await startNativeGreListener(app);
  await app.listen(Number(process.env.PORT ?? 3002), '0.0.0.0');
}

void bootstrap();
