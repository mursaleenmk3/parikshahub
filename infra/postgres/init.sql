\getenv app_password APP_DB_PASSWORD
\getenv logistics_password LOGISTICS_DB_PASSWORD
\getenv evaluation_password EVALUATION_DB_PASSWORD

CREATE ROLE application_user LOGIN PASSWORD :'app_password';
CREATE ROLE logistics_user LOGIN PASSWORD :'logistics_password';
CREATE ROLE evaluation_user LOGIN PASSWORD :'evaluation_password';

CREATE DATABASE applications_db OWNER application_user;
CREATE DATABASE logistics_db OWNER logistics_user;
CREATE DATABASE evaluation_db OWNER evaluation_user;

REVOKE CONNECT ON DATABASE applications_db FROM PUBLIC;
REVOKE CONNECT ON DATABASE logistics_db FROM PUBLIC;
REVOKE CONNECT ON DATABASE evaluation_db FROM PUBLIC;

\getenv gateway_password GATEWAY_DB_PASSWORD

CREATE ROLE gateway_user LOGIN PASSWORD :'gateway_password';
CREATE DATABASE gateway_db OWNER gateway_user;
REVOKE CONNECT ON DATABASE gateway_db FROM PUBLIC;