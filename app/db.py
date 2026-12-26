from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base
from sqlalchemy.orm import sessionmaker
import os
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")

if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL environment variable is required")

# Prefer recently used connections over opening another idle pooler socket.
# Check idle disconnects before executing a transaction, never retry a write.
pool_options = {}
if DATABASE_URL.startswith("postgresql"):
    pool_options = dict(pool_use_lifo=True, pool_pre_ping=True,
                        connect_args={"connect_timeout": 5})
engine = create_engine(DATABASE_URL, **pool_options)

SessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    bind=engine
)

Base = declarative_base()
