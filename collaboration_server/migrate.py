"""Create the initial schema explicitly, before running the service."""
import os
from sqlalchemy import create_engine
from .service import metadata, database_address

if __name__=='__main__':
    engine=create_engine(database_address(os.environ['INFONEXT_DATABASE_URL']))
    metadata.create_all(engine)
    engine.dispose()
    print('Estrutura do serviço de colaboração preparada.')
