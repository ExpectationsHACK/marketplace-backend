// First: error tracking must load before anything it watches.
import './instrument.js';
import { Logger, RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

/** Shared by main() and the e2e tests so both run the same pipeline. */
export function configureApp(app: NestExpressApplication) {
  const config = app.get(ConfigService<Env, true>);
  // The web app's server calls this API on behalf of browsers and forwards their IP in
  // X-Forwarded-For; trusting only those hops keeps per-client rate limits honest.
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  // Public photos are served at /uploads/<name> by PublicFilesController, outside the /api prefix.
  app.setGlobalPrefix('api', { exclude: [{ path: 'uploads/:name', method: RequestMethod.GET }] });
  app.enableCors({ origin: config.get('FRONTEND_ORIGIN', { infer: true }).split(','), credentials: false });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  const config = app.get(ConfigService<Env, true>);

  // Interactive docs are for development; production keeps the API surface unadvertised.
  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    const doc = new DocumentBuilder()
      .setTitle('Sokoni API')
      .setDescription('Marketplace API for classifieds and WhatsApp shops. See API.md for request and response examples.')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, doc));
  }

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  Logger.log(`Sokoni API on http://localhost:${port}/api (docs: /api/docs)`, 'Bootstrap');
}

if (process.env.NODE_ENV !== 'test') await bootstrap();
